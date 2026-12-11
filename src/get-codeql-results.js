const WORKFLOW_FILE = 'codeql-analysis.yml'
const ANALYSIS_ATTEMPTS = 12
const ANALYSIS_INTERVAL_MS = 5000
const getCodeQLAnalysisRef = require('./get-codeql-analysis-ref.js')

module.exports = async ({
  github,
  owner,
  repo,
  correlationId = process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT || '1'}`
    : undefined,
  sleep = wait
}) => {
  const scanResult = {
    created_at: null,
    url: null,
    results_count: null,
    error: null,
    environment: null,
    run_id: null,
    ref: null,
    commit_sha: null,
    language_results: []
  }

  if (!correlationId) {
    scanResult.error = 'A request workflow run ID is required to correlate CodeQL analyses'
    return scanResult
  }

  console.log(`Looking for CodeQL analyses in [${owner}/${repo}] for request [${correlationId}]`)
  let run
  try {
    run = await findCorrelatedRun({github, owner, repo, correlationId})
  } catch (error) {
    scanResult.error = `Could not retrieve correlated CodeQL workflow run: ${error.message}`
    return scanResult
  }
  if (!run) {
    scanResult.error = `No CodeQL workflow run matched request [${correlationId}]`
    return scanResult
  }
  if (!Number.isInteger(run.run_attempt)) {
    scanResult.error = `Correlated CodeQL workflow run [${run.id}] did not report its attempt number`
    return scanResult
  }
  if (typeof run.head_sha !== 'string' || run.head_sha.length === 0) {
    scanResult.error = `Correlated CodeQL workflow run [${run.id}] did not report its commit SHA`
    return scanResult
  }
  let analysisRef
  try {
    analysisRef = getCodeQLAnalysisRef(run.head_branch)
  } catch (error) {
    scanResult.error = `Correlated CodeQL workflow run [${run.id}] has an invalid head branch: ${error.message}`
    return scanResult
  }
  scanResult.run_id = run.id
  scanResult.ref = analysisRef
  scanResult.commit_sha = run.head_sha

  let jobs
  try {
    ({data: {jobs}} = await github.request(
      'GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs',
      {owner, repo, run_id: run.id, per_page: 100}
    ))
  } catch (error) {
    scanResult.error = `Could not retrieve jobs for correlated CodeQL run [${run.id}]: ${error.message}`
    return scanResult
  }

  const successfulLanguages = (jobs || [])
    .filter(job => job.status === 'completed' && job.conclusion === 'success')
    .map(job => {
      const match = /^Analyze \((.+)\)$/.exec(job.name)
      return match && match[1]
    })
    .filter(Boolean)

  if (successfulLanguages.length === 0) {
    scanResult.error = `Correlated CodeQL run [${run.id}] had no successful language jobs`
    return scanResult
  }

  const expectedCategories = new Map(successfulLanguages.map(language => [
    `codeql-request-${correlationId}-attempt-${run.run_attempt}-${language}`,
    language
  ]))
  let analysesByCategory = new Map()
  let analysisErrors = new Map()

  for (let attempt = 0; attempt < ANALYSIS_ATTEMPTS; attempt += 1) {
    let analyses
    try {
      ({data: analyses} = await github.rest.codeScanning.listRecentAnalyses({
        owner,
        repo,
        ref: analysisRef,
        per_page: 100
      }))
    } catch (error) {
      scanResult.error = `Could not retrieve CodeQL analyses: ${error.message}`
      return scanResult
    }

    analysesByCategory = new Map()
    analysisErrors = new Map()
    const seenCategories = new Set()
    for (const analysis of analyses) {
      const language = expectedCategories.get(analysis.category)
      if (language && analysis.commit_sha === run.head_sha && analysis.ref === analysisRef
        && !seenCategories.has(analysis.category)) {
        seenCategories.add(analysis.category)
        if (analysis.error) {
          analysisErrors.set(analysis.category, `${language}: ${analysis.error}`)
        } else if (Number.isFinite(analysis.results_count)) {
          analysesByCategory.set(analysis.category, {...analysis, language})
        }
      }
    }

    if (analysesByCategory.size + analysisErrors.size === expectedCategories.size) break
    if (attempt < ANALYSIS_ATTEMPTS - 1) await sleep(ANALYSIS_INTERVAL_MS)
  }

  const missingLanguages = [...expectedCategories.entries()]
    .filter(([category]) => !analysesByCategory.has(category) && !analysisErrors.has(category))
    .map(([, language]) => language)
  const analysisFailures = [...analysisErrors.values()]
  if (analysisFailures.length > 0 || missingLanguages.length > 0) {
    const details = []
    if (analysisFailures.length > 0) details.push(`analysis errors: ${analysisFailures.join('; ')}`)
    if (missingLanguages.length > 0) details.push(`unavailable for: ${missingLanguages.join(', ')}`)
    scanResult.error = `Correlated CodeQL analyses ${details.join('; ')}`
    return scanResult
  }

  const matchedAnalyses = [...analysesByCategory.values()]
  const analysisDates = matchedAnalyses.map(analysis => analysis.created_at).sort()
  scanResult.created_at = analysisDates[analysisDates.length - 1]
  scanResult.url = run.html_url
  scanResult.results_count = matchedAnalyses
    .reduce((total, analysis) => total + analysis.results_count, 0)
  scanResult.environment = (matchedAnalyses[0].environment || '').replace(/"/g, '')
  scanResult.language_results = matchedAnalyses.map(analysis => ({
    language: analysis.language,
    results_count: analysis.results_count,
    created_at: analysis.created_at
  }))

  console.log(`Matched ${matchedAnalyses.length} CodeQL language analyses to run [${run.id}] at [${run.head_sha}]`)
  return scanResult
}

async function findCorrelatedRun({github, owner, repo, correlationId}) {
  for (let page = 1; ; page += 1) {
    const {data: {workflow_runs = []}} = await github.request(
      'GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs',
      {
        owner,
        repo,
        workflow_id: WORKFLOW_FILE,
        event: 'workflow_dispatch',
        per_page: 100,
        page
      }
    )
    const run = workflow_runs.find(candidate =>
      candidate.display_title === `CodeQL scan request ${correlationId}`
      && candidate.event === 'workflow_dispatch'
    )
    if (run) return run
    if (workflow_runs.length < 100) return null
  }
}

function wait(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds))
}