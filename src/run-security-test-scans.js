async function runSecurityTestScans({ github, owner, repo, languages, languageDetection, correlation, expectedSha, core,
  startCodeQL = require('./start-and-wait-codeql.js'),
  getCodeQL = require('./get-codeql-results.js') }) {
  const { data: branch } = await github.rest.repos.getBranch({ owner, repo, branch: 'main' })
  if (!expectedSha || branch.commit?.sha !== expectedSha) {
    throw new Error('The isolated snapshot branch changed; refusing to scan a different revision')
  }
  await github.request('PUT /repos/{owner}/{repo}/actions/permissions', {
    owner, repo, enabled: true, allowed_actions: 'selected'
  })
  await github.request('PUT /repos/{owner}/{repo}/actions/permissions/selected-actions', {
    owner, repo, github_owned_allowed: false, verified_allowed: false,
    patterns_allowed: ['actions/checkout@*', 'github/codeql-action/*@*']
  })
  await github.request('PUT /repos/{owner}/{repo}/vulnerability-alerts', { owner, repo })

  // Alert visibility is not evidence that dependency analysis has finished.
  try {
    const alerts = await github.paginate('GET /repos/{owner}/{repo}/dependabot/alerts', {
      owner, repo, state: 'open', per_page: 100
    })
    const counts = { critical: 0, high: 0, medium: 0, low: 0, unknown: 0 }
    for (const alert of alerts) {
      const severity = alert.security_advisory?.severity
      counts[Object.hasOwn(counts, severity) ? severity : 'unknown']++
    }
    core.setOutput('dependabot', `UNVERIFIED readiness; ${alerts.length} visible open alert(s): ${JSON.stringify(counts)}. Empty or delayed alerts do not establish a clean scan.`)
  } catch (error) {
    core.setOutput('dependabot', `Unavailable: ${error.message}`)
    core.warning(`Dependabot results unavailable: ${error.message}`)
  }
  if (languages.length === 0) {
    core.setOutput('codeql', languageDetection === 'unavailable'
      ? 'Unavailable: language detection failed; no CodeQL scan dispatched'
      : 'Unavailable: no supported languages detected; no CodeQL scan dispatched')
    return
  }
  const scan = await startCodeQL({
    github, owner, repo, path: '.github/workflows/codeql-analysis.yml',
    ref: 'main', languages, correlationId: correlation
  })
  if (scan.head_sha !== expectedSha) throw new Error('CodeQL returned a different snapshot revision')
  core.setOutput('codeql_url', scan.run_url)
  core.setOutput('codeql', `${scan.scanStatus}: ${JSON.stringify(scan.languageResults)}`)
  const completed = new Set(scan.languageResults.filter(result => result.status === 'success').map(result => result.language))
  if (scan.scanResult !== 0 || scan.scanStatus !== 'success' || languages.some(language => !completed.has(language))) {
    throw new Error('CodeQL did not complete successfully for every selected language')
  }
  const result = await getCodeQL({ github, owner, repo, correlationId: correlation })
  if (result.error || result.commit_sha !== expectedSha || result.run_id !== scan.run_id
      || !Number.isFinite(result.results_count)
      || languages.some(language => !result.language_results?.some(analysis => analysis.language === language))) {
    throw new Error(`CodeQL analyses unavailable or mismatched: ${result.error || 'wrong run or revision'}`)
  }
  core.setOutput('codeql', `${result.results_count} result(s); ${JSON.stringify(result.language_results)}`)
}

module.exports = runSecurityTestScans
