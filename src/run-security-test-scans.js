const { runDefaultSetup } = require('./security-test-default-setup.js')
const { assertTestRepository, cleanupSecurityTest } = require('./cleanup-security-test.js')
const { observeDependabot, summarizeDependabot } = require('./security-test-dependabot.js')
const { writeFileSync } = require('node:fs')

async function runSecurityTestScans({ github, owner, repo, repositoryId, languages, languageDetection, expectedSha, core,
  scanCodeQL = runDefaultSetup, cleanup = cleanupSecurityTest, positiveControl = false,
  collectDependabot = observeDependabot,
  recordDependabot = evidence => writeFileSync('dependabot-evidence.json', JSON.stringify(evidence, null, 2)) }) {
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
    let cleaned = false
    try {
      await cleanup(target)
      cleaned = true
      core.setOutput('actions_cleanup', 'disabled-and-verified')
    } catch (error) {
      core.setOutput('actions_cleanup', `FAILED: ${error.message}`)
      failure = failure ? new AggregateError([failure, error], `${failure.message}; ${error.message}`) : error
    }
    // Native alerts do not require Actions. Stop managed runs before waiting for them.
    let result
    try {
      result = cleaned
        ? await collectDependabot({ ...target, expectedSha, positiveControl })
        : { readiness: 'unverified', status: 'unavailable', snapshot_sha: expectedSha,
          coverage: { status: 'unavailable' }, reason: 'Actions cleanup failed; observation not started' }
    } catch (error) {
      result = { readiness: 'unverified', status: 'unavailable', snapshot_sha: expectedSha,
        coverage: { status: 'unavailable' }, reason: error.message }
    }
    recordDependabot(result)
    const summary = summarizeDependabot(result)
    core.setOutput('dependabot_evidence', JSON.stringify(summary))
    core.setOutput('dependabot', `${summary.status}; UNVERIFIED readiness; ${summary.counts?.open ?? 'unknown'} visible open alert(s); graph coverage: ${summary.coverage.status}. ${summary.reason || 'No clean scan verdict.'}`)
    if (summary.status === 'unavailable') core.warning(`Dependabot results unavailable: ${summary.reason || 'observation failed'}`)
    if (positiveControl && (result.positive_control?.status !== 'observed'
        || result.status !== 'findings-observed' || result.coverage.status !== 'corroborated')) {
      const error = new Error('Dependabot positive control did not produce the expected open advisory')
      failure = failure ? new AggregateError([failure, error], `${failure.message}; ${error.message}`) : error
    }
  }
  if (failure) throw failure
}

module.exports = runSecurityTestScans
