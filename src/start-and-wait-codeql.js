const getCodeQLJobResults = require('./get-codeql-job-results.js')
const getCodeQLAnalysisRef = require('./get-codeql-analysis-ref.js')

const RUN_DISCOVERY_ATTEMPTS = 24
const RUN_DISCOVERY_INTERVAL_MS = 5000
const RUN_POLL_ATTEMPTS = 240
const RUN_POLL_INTERVAL_MS = 15000

module.exports = async ({
  github,
  owner,
  repo,
  path,
  ref,
  languages,
  correlationId = process.env.GITHUB_RUN_ID
    ? `${process.env.GITHUB_RUN_ID}-${process.env.GITHUB_RUN_ATTEMPT || '1'}`
    : undefined,
  sleep = wait
}) => {
  if (!correlationId) {
    throw new Error('A request workflow run ID is required to correlate the CodeQL scan')
  }

  const workflowId = path.split('/').pop()
  const refName = ref.replace(/^refs\/heads\//, '')
  const {data: {object: {sha: expectedSha}}} = await github.request(
    'GET /repos/{owner}/{repo}/git/ref/{ref}',
    {owner, repo, ref: `heads/${refName}`}
  )

  console.log(`Dispatching CodeQL workflow [${workflowId}] for ref [${refName}] at [${expectedSha}]`)
  await github.request('POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches', {
    owner,
    repo,
    workflow_id: workflowId,
    ref: refName,
    inputs: {request_id: String(correlationId)}
  })

  let run
  for (let attempt = 0; attempt < RUN_DISCOVERY_ATTEMPTS; attempt += 1) {
    const {data: {workflow_runs = []}} = await github.request(
      'GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs',
      {
        owner,
        repo,
        workflow_id: workflowId,
        event: 'workflow_dispatch',
        branch: refName,
        per_page: 100
      }
    )
    run = workflow_runs.find(candidate =>
      candidate.display_title === `CodeQL scan request ${correlationId}`
      && candidate.event === 'workflow_dispatch'
      && candidate.head_branch === refName
      && candidate.head_sha === expectedSha
    )
    if (run) break
    if (attempt < RUN_DISCOVERY_ATTEMPTS - 1) await sleep(RUN_DISCOVERY_INTERVAL_MS)
  }

  if (!run) {
    throw new Error(`No CodeQL run matched request [${correlationId}], ref [${refName}], and revision [${expectedSha}]`)
  }
  const analysisRef = getCodeQLAnalysisRef(run.head_branch)
  if (run.head_branch !== refName) {
    throw new Error(`CodeQL run [${run.id}] used branch [${run.head_branch}] instead of [${refName}]`)
  }

  console.log(`Waiting for correlated CodeQL run [${run.id}] to finish`)
  for (let attempt = 0; attempt < RUN_POLL_ATTEMPTS; attempt += 1) {
    const {data: currentRun} = await github.request(
      'GET /repos/{owner}/{repo}/actions/runs/{run_id}',
      {owner, repo, run_id: run.id}
    )

    if (currentRun.status === 'completed') {
      const {data: {jobs}} = await github.request(
        'GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs',
        {owner, repo, run_id: run.id, per_page: 100}
      )
      const scan = getCodeQLJobResults({
        jobs,
        languages,
        workflowConclusion: currentRun.conclusion
      })

      console.log(`Workflow [${currentRun.name}] concluded with status [${currentRun.conclusion}]: ${currentRun.html_url}`)
      console.log(`CodeQL language results: ${JSON.stringify(scan.languageResults)}`)
      return {
        scanResult: scan.scanResult,
        run_id: run.id,
        run_url: currentRun.html_url,
        ref: analysisRef,
        head_sha: run.head_sha,
        scanStatus: scan.scanStatus,
        languageResults: scan.languageResults
      }
    }

    if (attempt < RUN_POLL_ATTEMPTS - 1) await sleep(RUN_POLL_INTERVAL_MS)
  }

  throw new Error(`CodeQL run [${run.id}] did not complete within the polling limit`)
}

function wait(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds))
}