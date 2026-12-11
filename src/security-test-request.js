const TEST_MODE = 'Isolated security test (never promote)'

function isSecurityTest(issue) {
  return String(issue.title || '').startsWith('[Security test]')
    || String(issue.body || '').includes(TEST_MODE)
}

async function prepareSecurityTest({ github, context, core, sandboxOwner, enabled }) {
  const { owner, repo } = context.repo
  const issueNumber = context.payload.inputs?.issue || context.payload.issue?.number
  if (!/^[1-9]\d*$/.test(String(issueNumber)) || !Number.isSafeInteger(Number(issueNumber))) {
    throw new Error('A positive issue number is required')
  }
  const { data: issue } = await github.rest.issues.get({
    owner, repo, issue_number: Number(issueNumber)
  })
  if (!isSecurityTest(issue) || !String(issue.body || '').includes(TEST_MODE)) {
    throw new Error('Use the dedicated security test issue form; normal requests cannot enter the test lane')
  }
  if (issue.pull_request || issue.state !== 'open') {
    throw new Error('Security tests require an open test issue, not a pull request')
  }
  core.setOutput('issue', String(issue.number))
  const { data: permission } = await github.rest.repos.getCollaboratorPermissionLevel({
    owner, repo, username: context.actor
  })
  if (!['admin', 'maintain', 'write'].includes(permission.permission)) {
    throw new Error('A maintainer with write access must comment /test-action to authorize this attempt')
  }
  if (enabled !== 'true') {
    throw new Error('Security tests are disabled: configure the isolated test environment before enabling SECURITY_TESTS_ENABLED')
  }
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(sandboxOwner || '')
      || sandboxOwner.toLowerCase() === owner.toLowerCase()) {
    throw new Error('SECURITY_TEST_OWNER must identify a dedicated organization, not the request organization')
  }
  const matches = [...String(issue.body).matchAll(/^uses: ([^\r\n]+)$/gm)]
  if (matches.length !== 1) throw new Error('Provide exactly one uses: owner/repository[@ref] line')
  const action = /^([a-zA-Z0-9][a-zA-Z0-9-]{0,38})\/([a-zA-Z0-9_.-]+)(?:@([a-zA-Z0-9_./-]+))?$/.exec(matches[0][1].trim())
  if (!action || action[2] === '.' || action[2] === '..') {
    throw new Error('Only public repository-root actions are supported; use owner/repository[@ref]')
  }
  const [, sourceOwner, sourceRepo, requestedRef] = action
  const { data: source } = await github.rest.repos.get({ owner: sourceOwner, repo: sourceRepo })
  if (source.private !== false || !/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(source.full_name || '')) {
    throw new Error('The source must resolve to a public GitHub repository')
  }
  if (!source.license?.spdx_id || source.license.spdx_id === 'NOASSERTION') {
    throw new Error('A recognized source license is required before publishing a public test snapshot; review redistribution permission first')
  }
  if (source.full_name.split('/')[0].toLowerCase() === sandboxOwner.toLowerCase()) {
    throw new Error('The source must be outside the dedicated test organization')
  }
  const [canonicalOwner, canonicalRepo] = source.full_name.split('/')
  const { data: commit } = await github.rest.repos.getCommit({
    owner: canonicalOwner, repo: canonicalRepo, ref: requestedRef || source.default_branch
  })
  if (!/^[a-f0-9]{40}$/.test(commit.sha || '')) throw new Error('GitHub did not return an exact source commit')
  const runId = String(context.runId)
  const attempt = String(process.env.GITHUB_RUN_ATTEMPT || '1')
  if (!/^[1-9]\d*$/.test(runId) || !/^[1-9]\d*$/.test(attempt)) {
    throw new Error('A workflow run and attempt are required')
  }
  const repository = `security-test-${issue.number}-${runId}-${attempt}`
  if (repository.length > 100) throw new Error('Generated test repository name is too long')
  core.setOutput('source', source.full_name)
  core.setOutput('sha', commit.sha)
  core.setOutput('repository', repository)
  core.setOutput('correlation', `${runId}-${attempt}`)
}

function assertFreshAttempt(repository, correlation, runId, attempt) {
  if (!/^[1-9]\d*$/.test(String(runId)) || !/^[1-9]\d*$/.test(String(attempt))
      || !new RegExp(`^security-test-[1-9]\\d*-${runId}-${attempt}$`).test(repository || '')
      || correlation !== `${runId}-${attempt}`) {
    throw new Error('Stale test attempt: comment /test-action or rerun ALL jobs; rerunning only failed jobs is not a fresh test')
  }
}

module.exports = { TEST_MODE, isSecurityTest, prepareSecurityTest, assertFreshAttempt }
