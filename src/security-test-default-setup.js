const LANGUAGE_MAP = {
  C: 'c-cpp', 'C++': 'c-cpp', 'C#': 'csharp', Go: 'go',
  Java: 'java-kotlin', Kotlin: 'java-kotlin',
  JavaScript: 'javascript-typescript', TypeScript: 'javascript-typescript',
  Python: 'python', Ruby: 'ruby', Swift: 'swift'
}

function getDefaultSetupLanguages(languages) {
  if (!languages || typeof languages !== 'object' || Array.isArray(languages)) {
    throw new TypeError('Linguist languages must be an object')
  }
  return [...new Set(Object.entries(LANGUAGE_MAP).filter(([name]) => languages[name]).map(([, value]) => value))]
}

function analysisLanguage(analysis) {
  let environment
  try {
    environment = JSON.parse(analysis.environment)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return undefined
  }
  const aliases = { cpp: 'c-cpp', java: 'java-kotlin', javascript: 'javascript-typescript' }
  return aliases[environment?.language] || environment?.language
}

async function runDefaultSetup({ github, owner, repo, expectedSha, repositoryId, languages,
  sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)) }) {
  const { data: properties } = await github.request('GET /repos/{owner}/{repo}/properties/values', { owner, repo })
  if (!Array.isArray(properties)
      || properties.some(property => property.property_name === 'github-codeql-config-file' && property.value)) {
    throw new Error('Default setup requires no inherited custom CodeQL configuration property')
  }
  const { data: before } = await github.request('GET /repos/{owner}/{repo}/code-scanning/default-setup', { owner, repo })
  if (before.state !== 'not-configured') throw new Error('Default setup already exists on this supposedly fresh snapshot')
  const { status, data: accepted } = await github.request('PATCH /repos/{owner}/{repo}/code-scanning/default-setup', {
    owner, repo, state: 'configured', runner_type: 'standard', query_suite: 'default', languages
  })
  if (status !== 202 || !Number.isSafeInteger(accepted.run_id) || accepted.run_id <= 0) {
    throw new Error('Default setup did not return a new validation run identity; no latest-run fallback is allowed')
  }
  let run
  for (let attempt = 0; attempt < 240; attempt++) {
    ({ data: run } = await github.request('GET /repos/{owner}/{repo}/actions/runs/{run_id}', {
      owner, repo, run_id: accepted.run_id
    }))
    if (run.id !== accepted.run_id || run.repository?.id !== repositoryId
        || run.head_sha !== expectedSha || run.head_branch !== 'main' || run.run_attempt !== 1) {
      throw new Error('The default-setup run does not match the isolated repository and snapshot SHA')
    }
    if (run.status === 'completed') break
    if (attempt === 239) throw new Error('Default setup did not complete within the polling limit')
    await sleep(5000)
  }
  if (run.conclusion !== 'success') throw new Error(`Default setup run ${run.id} concluded ${run.conclusion}`)
  let configured
  for (let attempt = 0; attempt < 12; attempt++) {
    ({ data: configured } = await github.request('GET /repos/{owner}/{repo}/code-scanning/default-setup', { owner, repo }))
    if (configured.state === 'configured') break
    if (configured.state !== 'not-configured') throw new Error('GitHub returned an unknown default-setup configuration state')
    if (attempt < 11) await sleep(5000)
  }
  if (configured.state !== 'configured' || configured.runner_type !== 'standard' || configured.query_suite !== 'default'
      || !Array.isArray(configured.languages)
      || configured.languages.length !== languages.length
      || languages.some(language => !configured.languages.includes(language))) {
    throw new Error('Default setup did not confirm the requested languages and standard hosted runner')
  }
  const started = Date.parse(run.created_at)
  if (!Number.isFinite(started)) throw new Error('The default-setup run did not report its creation time')
  for (let attempt = 0; attempt < 24; attempt++) {
    const analyses = await github.paginate('GET /repos/{owner}/{repo}/code-scanning/analyses', {
      owner, repo, ref: 'refs/heads/main', per_page: 100
    })
    const matched = new Map()
    for (const analysis of analyses) {
      const language = analysisLanguage(analysis)
      if (languages.includes(language) && !matched.has(language)
          && analysis.commit_sha === expectedSha && analysis.ref === 'refs/heads/main'
          && analysis.tool?.name === 'CodeQL'
          && analysis.analysis_key?.startsWith('dynamic/github-code-scanning/codeql')
          && Date.parse(analysis.created_at) >= started) {
        matched.set(language, analysis)
      }
    }
    if (matched.size === languages.length) {
      const results = [...matched.entries()].map(([language, analysis]) => {
        if (analysis.error || !Number.isSafeInteger(analysis.results_count) || analysis.results_count < 0
            || !Number.isSafeInteger(analysis.id) || analysis.id <= 0) {
          throw new Error(`Default-setup analysis for ${language} failed or returned incomplete results`)
        }
        return { language, analysis_id: analysis.id, results_count: analysis.results_count }
      })
      return {
        run_id: run.id, run_attempt: run.run_attempt, run_url: run.html_url,
        runner_type: 'standard', query_suite: 'default',
        snapshot_sha: expectedSha, ref: 'refs/heads/main', languages: results,
        results_count: results.reduce((sum, result) => sum + result.results_count, 0)
      }
    }
    if (attempt < 23) await sleep(5000)
  }
  throw new Error('Default-setup analyses are unavailable for one or more requested languages at the exact snapshot SHA')
}

module.exports = { getDefaultSetupLanguages, runDefaultSetup }
