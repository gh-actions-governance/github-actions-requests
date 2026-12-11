const { runDefaultSetup } = require('./security-test-default-setup.js')
const { assertTestRepository, cleanupSecurityTest } = require('./cleanup-security-test.js')

async function runSecurityTestScans({ github, owner, repo, repositoryId, languages, languageDetection, expectedSha, core,
  scanCodeQL = runDefaultSetup, cleanup = cleanupSecurityTest }) {
  const target = { github, owner, repo, repositoryId }
  await assertTestRepository(target)
  let failure
  try {
    const { data: branch } = await github.rest.repos.getBranch({ owner, repo, branch: 'main' })
    if (!expectedSha || branch.commit?.sha !== expectedSha) {
      throw new Error('The isolated snapshot branch changed; refusing to scan a different revision')
    }
    await github.request('PUT /repos/{owner}/{repo}/vulnerability-alerts', { owner, repo })
    if (languages.length === 0) {
      core.setOutput('codeql_status', 'unavailable')
      core.setOutput('codeql', languageDetection === 'unavailable'
        ? 'Unavailable: language detection failed; default setup not started'
        : 'Unavailable: no default-setup-supported languages detected')
    } else {
      await github.request('PUT /repos/{owner}/{repo}/actions/permissions', {
        owner, repo, enabled: false, allowed_actions: 'selected'
      })
      await github.request('PUT /repos/{owner}/{repo}/actions/permissions/selected-actions', {
        owner, repo, github_owned_allowed: false, verified_allowed: false,
        patterns_allowed: ['actions/checkout@*', 'github/codeql-action/*@*']
      })
      await github.request('PUT /repos/{owner}/{repo}/actions/permissions', {
        owner, repo, enabled: true, allowed_actions: 'selected'
      })
      const result = await scanCodeQL({ ...target, expectedSha, languages })
      const { data: after } = await github.rest.repos.getBranch({ owner, repo, branch: 'main' })
      if (after.commit?.sha !== expectedSha) throw new Error('The snapshot changed during default setup')
      core.setOutput('codeql_url', result.run_url)
      core.setOutput('codeql_status', 'success')
      core.setOutput('codeql_evidence', JSON.stringify(result))
      core.setOutput('codeql', `${result.results_count} result(s); ${JSON.stringify(result.languages)}`)
    }
  } catch (error) {
    core.setOutput('codeql_status', 'failure')
    failure = error
  } finally {
    // Collect observations even when CodeQL fails; alert processing has no completion proof.
    try {
      const result = await require('./dependabot.js')({ github, owner, repo })
      core.setOutput('dependabot', `UNVERIFIED readiness; ${result.totalAlerts} visible open alert(s): ${JSON.stringify(result.alertCountsBySeverity)}. Empty or delayed alerts do not establish a clean scan.`)
      core.setOutput('dependabot_evidence', JSON.stringify({ readiness: 'unverified', ...result }))
    } catch (error) {
      core.setOutput('dependabot', `Unavailable: ${error.message}`)
      core.warning(`Dependabot results unavailable: ${error.message}`)
    }
    try {
      await cleanup(target)
      core.setOutput('actions_cleanup', 'disabled-and-verified')
    } catch (error) {
      core.setOutput('actions_cleanup', `FAILED: ${error.message}`)
      failure = failure ? new AggregateError([failure, error], `${failure.message}; ${error.message}`) : error
    }
  }
  if (failure) throw failure
}

module.exports = runSecurityTestScans
