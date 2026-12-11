const assert = require('node:assert/strict')
const test = require('node:test')
const { cleanupSecurityTest } = require('./cleanup-security-test.js')

function fixture({ actualId = 123, enabled = false, disableError, cancelError, active = true, completes = true } = {}) {
  const calls = []
  const github = {
    rest: { repos: { get: async () => ({ data: { id: actualId, full_name: 'disposable/security-test-42-123-1', fork: false } }) } },
    paginate: async () => Array.isArray(active) ? active : active ? [{ id: 7, status: 'in_progress' }] : [],
    request: async (route, args) => {
      calls.push([route, args])
      if (route.startsWith('PUT ') && disableError) throw disableError
      if (route.endsWith('/cancel') && cancelError) throw cancelError
      if (route.endsWith('/actions/runs/{run_id}')) return { data: { status: completes ? 'completed' : 'in_progress' } }
      return { data: { enabled } }
    }
  }
  return { calls, run: () => cleanupSecurityTest({
    github, owner: 'disposable', repo: 'security-test-42-123-1', repositoryId: 123, sleep: async () => {}
  }) }
}

test('cleanup disables future workflows before canceling active runs and verifies the setting', async () => {
  const f = fixture()
  await f.run()
  assert.equal(f.calls[0][0], 'PUT /repos/{owner}/{repo}/actions/permissions')
  assert.equal(f.calls[0][1].enabled, false)
  assert.ok(f.calls.some(([call]) => call.endsWith('/cancel')))
  assert.equal(f.calls.at(-1)[0], 'GET /repos/{owner}/{repo}/actions/permissions')
})

test('already stopped or concurrently completed runs make cleanup idempotent', async () => {
  await fixture({ active: false }).run()
  await fixture({ cancelError: Object.assign(new Error('already completed'), { status: 409 }) }).run()
})

test('identity changes refuse all mutations; failures still attempt final verification', async () => {
  const changed = fixture({ actualId: 456 })
  await assert.rejects(changed.run, /identity changed/)
  assert.deepEqual(changed.calls, [])
  for (const options of [
    { enabled: true }, { disableError: new Error('cannot disable') },
    { cancelError: new Error('cannot cancel') }, { completes: false }
  ]) {
    const f = fixture(options)
    await assert.rejects(f.run, /cleanup could not be verified/)
    assert.equal(f.calls.at(-1)[0], 'GET /repos/{owner}/{repo}/actions/permissions')
  }
})

test('one cancellation failure does not prevent attempts to stop the other isolated runs', async () => {
  const f = fixture({
    active: [{ id: 7, status: 'in_progress' }, { id: 8, status: 'queued' }],
    cancelError: new Error('cancel denied')
  })
  await assert.rejects(f.run, /cleanup could not be verified/)
  assert.equal(f.calls.filter(([route]) => route.endsWith('/cancel')).length, 2)
})
