const assert = require('node:assert/strict')
const test = require('node:test')
const runScans = require('./run-security-test-scans.js')
const SHA = 'b'.repeat(40)

function fixture({ branchSha = SHA, alerts = [], alertError, codeqlError, scanResult = 0, scanStatus = 'success', resultSha = SHA, languages = ['javascript'], languageDetection } = {}) {
  const calls = []
  const outputs = {}
  const github = {
    rest: { repos: { getBranch: async () => ({ data: { commit: { sha: branchSha } } }) } },
    request: async (route, args) => { calls.push([route, args]) },
    paginate: async (_, args) => {
      calls.push(['alerts', args])
      if (alertError) throw alertError
      return alerts
    }
  }
  return {
    calls, outputs,
    run: () => runScans({
      github, owner: 'disposable', repo: 'security-test-42-123-1', languages, languageDetection,
      correlation: '123-1', expectedSha: SHA,
      core: { setOutput: (name, value) => { outputs[name] = value }, warning() {} },
      startCodeQL: async args => {
        calls.push(['codeql', args])
        return {
          head_sha: SHA, run_id: 7, run_url: 'https://example.invalid/7',
          scanStatus: scanResult ? 'failure' : scanStatus,
          languageResults: [{ language: 'javascript', status: 'success' }], scanResult
        }
      },
      getCodeQL: async () => ({
        error: codeqlError, run_id: 7, commit_sha: resultSha,
        results_count: 2, language_results: [{ language: 'javascript', results_count: 2 }]
      })
    })
  }
}

test('runs scans only on the exact new snapshot and correlates CodeQL results', async () => {
  const f = fixture({ alerts: [{ security_advisory: { severity: 'critical' } }] })
  await f.run()
  assert.match(f.outputs.codeql, /2 result/)
  assert.match(f.outputs.dependabot, /UNVERIFIED readiness; 1 visible/)
  assert.match(f.outputs.dependabot, /"critical":1/)
  const [, dispatch] = f.calls.find(([call]) => call === 'codeql')
  assert.equal(dispatch.correlationId, '123-1')
  assert.ok(f.calls.every(([, args]) => args.repo === 'security-test-42-123-1'))
})

test('empty or inaccessible Dependabot alerts cannot be reported as a clean scan', async () => {
  const empty = fixture()
  await empty.run()
  assert.match(empty.outputs.dependabot, /UNVERIFIED.*Empty or delayed alerts do not establish a clean scan/)
  const failed = fixture({ alertError: new Error('403 access denied') })
  await failed.run()
  assert.match(failed.outputs.dependabot, /Unavailable: 403/)
  assert.match(failed.outputs.codeql, /2 result/)
})

test('changed snapshots, failed scans, stale and unavailable analyses fail explicitly', async () => {
  const moved = fixture({ branchSha: 'c'.repeat(40) })
  await assert.rejects(moved.run, /snapshot branch changed/)
  assert.deepEqual(moved.calls, [])
  for (const options of [
    { scanResult: 1 }, { scanStatus: 'partial' }, { languages: ['javascript', 'python'] },
    { resultSha: 'c'.repeat(40) }, { codeqlError: 'delayed analysis' }
  ]) {
    const f = fixture(options)
    await assert.rejects(f.run, /did not complete|unavailable or mismatched/)
    assert.doesNotMatch(f.outputs.codeql, /2 result/)
  }
})

test('unsupported or unavailable languages do not dispatch CodeQL, but still collect dependency observations', async () => {
  for (const languageDetection of ['success', 'unavailable']) {
    const f = fixture({ languages: [], languageDetection })
    await f.run()
    assert.match(f.outputs.codeql, /Unavailable:/)
    assert.match(f.outputs.dependabot, /UNVERIFIED/)
    assert.ok(!f.calls.some(([call]) => call === 'codeql'))
  }
})
