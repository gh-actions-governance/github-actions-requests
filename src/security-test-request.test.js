const assert = require('node:assert/strict')
const test = require('node:test')
const { TEST_MODE, prepareSecurityTest, isSecurityTest, assertFreshAttempt } = require('./security-test-request.js')
const findAction = require('./find-action-from-issue.js')

function fixture(options = {}) {
  const outputs = {}
  const calls = []
  const issue = {
    number: 42, state: 'open', title: '[Security test] fixture/action',
    body: `### Request mode\n\n${TEST_MODE}\n\n### Action to test\n\nuses: fixture/action@v1`,
    ...options.issue
  }
  const github = { rest: {
    issues: { get: async () => ({ data: issue }) },
    repos: {
      getCollaboratorPermissionLevel: async () => ({ data: { permission: options.permission || 'write' } }),
      get: async args => {
        calls.push(args)
        return { data: { full_name: 'fixture/action', private: false, default_branch: 'main', license: { spdx_id: 'MIT' }, ...options.source } }
      },
      getCommit: async args => {
        calls.push(args)
        return { data: { sha: 'a'.repeat(40) } }
      }
    }
  } }
  const core = { setOutput: (key, value) => { outputs[key] = value } }
  const context = {
    repo: { owner: 'requests', repo: 'actions' }, actor: 'maintainer', runId: 123,
    payload: { issue: { number: 42 } }, ...options.context
  }
  return {
    outputs, calls, github, core, context,
    run: () => prepareSecurityTest({ github, core, context, sandboxOwner: options.sandboxOwner || 'disposable-tests', enabled: options.enabled || 'true' })
  }
}

test('resolves one public action to an immutable commit and attempt-specific destination', async () => {
  const f = fixture()
  await f.run()
  assert.equal(f.outputs.source, 'fixture/action')
  assert.equal(f.outputs.sha, 'a'.repeat(40))
  assert.equal(f.outputs.repository, `security-test-42-123-${process.env.GITHUB_RUN_ATTEMPT || '1'}`)
  assert.equal(f.calls[1].ref, 'v1')
})

test('canonical source and default branch are resolved for a repository-only request', async () => {
  const f = fixture({
    issue: { body: `${TEST_MODE}\n\nuses: previous/action` },
    source: { full_name: 'canonical/action', default_branch: 'trunk' }
  })
  await f.run()
  assert.deepEqual(f.calls[1], { owner: 'canonical', repo: 'action', ref: 'trunk' })
})

test('blocks untrusted actors, unconfigured tests, private sources, and normal or closed requests', async () => {
  for (const [options, error] of [
    [{ permission: 'read' }, /maintainer/],
    [{ enabled: 'false' }, /disabled/],
    [{ sandboxOwner: 'requests' }, /dedicated organization/],
    [{ sandboxOwner: 'fixture' }, /outside the dedicated/],
    [{ source: { private: true } }, /public GitHub/],
    [{ source: { license: null } }, /recognized source license/],
    [{ issue: { title: 'Normal request', body: 'uses: fixture/action' } }, /dedicated security test/],
    [{ issue: { state: 'closed' } }, /open test issue/],
    [{ issue: { pull_request: {} } }, /not a pull request/]
  ]) {
    const f = fixture(options)
    await assert.rejects(f.run, error)
    assert.equal(f.outputs.repository, undefined)
  }
})

test('rejects hostile, duplicate and unsupported uses entries before repository lookup', async () => {
  for (const body of [
    'uses: fixture/action;echo pwned',
    'uses: fixture/action/subpath@v1',
    'uses: fixture/action\n\nuses: other/action',
    'uses: fixture/..',
    'uses: fixture/action@v1$(echo bad)',
    'not an action'
  ]) {
    const f = fixture({ issue: { body: `${TEST_MODE}\n\n${body}` } })
    await assert.rejects(f.run, /uses:|repository-root/)
    assert.deepEqual(f.calls, [])
  }
})

test('rejects hostile dispatch input and stale partial reruns', async () => {
  const f = fixture({ context: { payload: { inputs: { issue: '42;echo bad' } } } })
  await assert.rejects(f.run, /positive issue number/)
  assertFreshAttempt('security-test-42-123-2', '123-2', 123, 2)
  assert.throws(() => assertFreshAttempt('security-test-42-123-1', '123-1', 123, 2), /rerun ALL jobs/)
  assert.throws(() => assertFreshAttempt('real-action', '123-2', 123, 2), /Stale test attempt/)
})

test('the normal parser refuses test issues before fork outputs or repository lookup', async () => {
  for (const issue of [
    { title: '[Security test] action', body: 'uses: fixture/action' },
    { title: 'changed title', body: `${TEST_MODE}\n\nuses: fixture/action` }
  ]) {
    assert.equal(isSecurityTest(issue), true)
    const f = fixture({ issue })
    await assert.rejects(findAction({
      github: f.github, core: f.core, owner: 'requests', repo: 'actions', issue_number: 42
    }), /cannot use the normal scan, Dependabot, or final-signoff/)
    assert.equal(f.outputs.owner, undefined)
    assert.deepEqual(f.calls, [])
  }
})
