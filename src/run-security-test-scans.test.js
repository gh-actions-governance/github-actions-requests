const assert = require('node:assert/strict')
const test = require('node:test')
const runScans = require('./run-security-test-scans.js')
const SHA = 'b'.repeat(40)

function fixture({ branchSha = SHA, alertError, codeqlError, cleanupError, requestError, languages = ['javascript-typescript'], languageDetection } = {}) {
  const calls = []
  const outputs = {}
  const github = {
    rest: { repos: {
      get: async () => ({ data: { id: 123, full_name: 'disposable/security-test-42-123-1', fork: false } }),
      getBranch: async () => ({ data: { commit: { sha: branchSha } } })
    } },
    request: async (route, args) => {
      calls.push([route, args])
      if (requestError && route.endsWith(requestError)) throw new Error('settings permission denied')
    },
    graphql: async () => {
      if (alertError) throw alertError
      return { repository: { vulnerabilityAlerts: { nodes: [], pageInfo: { hasNextPage: false } } } }
    }
  }
  return {
    calls, outputs,
    run: () => runScans({
      github, owner: 'disposable', repo: 'security-test-42-123-1', repositoryId: 123,
      languages, languageDetection, expectedSha: SHA,
      core: { setOutput: (name, value) => { outputs[name] = value }, warning() {} },
      scanCodeQL: async args => {
        calls.push(['codeql', args])
        if (codeqlError) throw codeqlError
        return { snapshot_sha: SHA, run_url: 'https://example.invalid/7', results_count: 2, languages: [] }
      },
      cleanup: async args => {
        calls.push(['cleanup', args])
        if (cleanupError) throw cleanupError
      }
    })
  }
}

test('enables only required services, reads results, then always disables Actions', async () => {
  const f = fixture()
  await f.run()
  assert.match(f.outputs.codeql, /2 result/)
  assert.match(f.outputs.dependabot, /UNVERIFIED readiness; 0 visible/)
  assert.equal(f.outputs.actions_cleanup, 'disabled-and-verified')
  assert.ok(f.calls.every(([, args]) => args.repo === 'security-test-42-123-1'))
  assert.equal(f.calls.at(-1)[0], 'cleanup')
  const allow = f.calls.findIndex(([call]) => call.endsWith('/selected-actions'))
  const enable = f.calls.findIndex(([call, args]) => call.endsWith('/actions/permissions') && args.enabled === true)
  assert.ok(allow < enable)
})

test('CodeQL and branch failures still attempt cleanup and preserve their errors', async () => {
  for (const options of [
    { branchSha: 'c'.repeat(40) }, { codeqlError: new Error('default setup failed') },
    { requestError: '/selected-actions' }, { requestError: '/actions/permissions' },
    { requestError: '/vulnerability-alerts' }
  ]) {
    const f = fixture(options)
    await assert.rejects(f.run, /snapshot branch changed|default setup failed|settings permission denied/)
    assert.equal(f.calls.at(-1)[0], 'cleanup')
    assert.equal(f.outputs.actions_cleanup, 'disabled-and-verified')
    assert.equal(f.outputs.codeql_status, 'failure')
  }
})

test('failed cleanup cannot be reported as success, including after a scan error', async () => {
  for (const codeqlError of [undefined, new Error('scan failed')]) {
    const f = fixture({ cleanupError: new Error('cannot disable Actions'), codeqlError })
    await assert.rejects(f.run, codeqlError ? /scan failed; cannot disable Actions/ : /cannot disable Actions/)
    assert.match(f.outputs.actions_cleanup, /FAILED/)
  }
})

test('unavailable Dependabot does not become zero findings or prevent cleanup', async () => {
  const f = fixture({ alertError: new Error('403 access denied') })
  await f.run()
  assert.match(f.outputs.dependabot, /Unavailable: 403/)
  assert.equal(f.outputs.dependabot_evidence, undefined)
  assert.equal(f.outputs.actions_cleanup, 'disabled-and-verified')
})

test('unsupported and failed language detection skip CodeQL but still collect alerts and clean up', async () => {
  for (const languageDetection of ['success', 'unavailable']) {
    const f = fixture({ languages: [], languageDetection })
    await f.run()
    assert.match(f.outputs.codeql, /Unavailable:/)
    assert.match(f.outputs.dependabot, /UNVERIFIED/)
    assert.ok(!f.calls.some(([call]) => call === 'codeql'))
    assert.ok(!f.calls.some(([call]) => call.endsWith('/actions/permissions')))
    assert.equal(f.outputs.actions_cleanup, 'disabled-and-verified')
  }
})
