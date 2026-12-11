const assert = require('node:assert/strict')
const test = require('node:test')
const { getDefaultSetupLanguages, runDefaultSetup } = require('./security-test-default-setup.js')
const SHA = 'b'.repeat(40)

function fixture({ wrongSha, conclusion = 'success', configuredLanguages = ['javascript-typescript'], missing = false,
  error, responseStatus = 202, configuredBefore = false, customConfig = false, status = 'completed', runAttempt = 1,
  configurationDelay = 0 } = {}) {
  let configReads = 0
  let analysisReads = 0
  let actionsEnabled = false
  const calls = []
  const github = {
    rest: { repos: {
      get: async () => ({ data: { id: 123, full_name: 'disposable/security-test-42-123-1', fork: false } }),
      getBranch: async () => ({ data: { commit: { sha: SHA } } })
    } },
    graphql: async () => ({ repository: { vulnerabilityAlerts: { nodes: [], pageInfo: { hasNextPage: false } } } }),
    request: async (route, args) => {
      calls.push([route, args])
      if (route.startsWith('PUT ')) {
        if (typeof args.enabled === 'boolean') actionsEnabled = args.enabled
        return {}
      }
      if (route.endsWith('/actions/permissions')) return { data: { enabled: actionsEnabled } }
      if (route.endsWith('/properties/values')) return { data: customConfig ? [{ property_name: 'github-codeql-config-file', value: 'remote=untrusted/config@main:codeql.yml' }] : [] }
      if (route.startsWith('GET ') && route.endsWith('/default-setup')) return { data: {
        state: configReads++ > configurationDelay || configuredBefore ? 'configured' : 'not-configured',
        runner_type: 'standard', languages: configuredLanguages, query_suite: 'default'
      } }
      if (route.startsWith('PATCH ')) return { status: responseStatus, data: { run_id: 7 } }
      if (route.endsWith('/actions/runs/{run_id}')) return { data: {
        id: 7, repository: { id: 123 }, head_sha: wrongSha || SHA, head_branch: 'main',
        status, conclusion, created_at: '2026-01-01T00:00:00Z', run_attempt: runAttempt,
        html_url: 'https://github.com/disposable/security-test-42-123-1/actions/runs/7'
      } }
      throw new Error(`Unexpected request ${route}`)
    },
    paginate: async route => {
      if (route.endsWith('/actions/runs')) return [{ id: 7, status: 'completed' }]
      analysisReads++
      return missing || analysisReads === 1 ? [] : [{
        id: 9, commit_sha: SHA, ref: 'refs/heads/main',
        environment: '{"language":"javascript-typescript"}', tool: { name: 'CodeQL' },
        analysis_key: 'dynamic/github-code-scanning/codeql:analyze',
        created_at: '2026-01-01T00:01:00Z', error, results_count: 2
      }]
    }
  }
  return { github, calls, run: () => runDefaultSetup({
    github, owner: 'disposable', repo: 'security-test-42-123-1', repositoryId: 123,
    expectedSha: SHA, languages: ['javascript-typescript'], sleep: async () => {}
  }) }
}

test('maps Linguist names to default-setup API languages, never to workflow input', () => {
  assert.deepEqual(getDefaultSetupLanguages({ TypeScript: 20, JavaScript: 10, Kotlin: 4, 'C++': 2, Ruby: 1 }), [
    'c-cpp', 'java-kotlin', 'javascript-typescript', 'ruby'
  ])
  assert.throws(() => getDefaultSetupLanguages(null), /must be an object/)
})

test('real default-setup and cleanup helpers compose on success and scan failure', async () => {
  const runScans = require('./run-security-test-scans.js')
  const { cleanupSecurityTest } = require('./cleanup-security-test.js')
  for (const conclusion of ['success', 'failure']) {
    const f = fixture({ conclusion })
    const outputs = {}
    const operation = runScans({
      github: f.github, owner: 'disposable', repo: 'security-test-42-123-1', repositoryId: 123,
      expectedSha: SHA, languages: ['javascript-typescript'],
      core: { setOutput: (name, value) => { outputs[name] = value }, warning() {} },
      scanCodeQL: args => runDefaultSetup({ ...args, sleep: async () => {} }),
      cleanup: args => cleanupSecurityTest({ ...args, sleep: async () => {} }),
      collectDependabot: async () => {
        assert.equal(f.calls.at(-1)[0], 'GET /repos/{owner}/{repo}/actions/permissions')
        return { status: 'no-findings-observed', readiness: 'unverified',
          coverage: { status: 'partial' }, counts: { open: 0 } }
      },
      recordDependabot: () => {}
    })
    if (conclusion === 'success') await operation
    else await assert.rejects(operation, /concluded failure/)
    assert.equal(outputs.actions_cleanup, 'disabled-and-verified')
    assert.equal(outputs.codeql_status, conclusion)
    assert.match(outputs.dependabot, /UNVERIFIED readiness/)
    assert.equal(f.calls.at(-1)[0], 'GET /repos/{owner}/{repo}/actions/permissions')
    assert.ok(f.calls.some(([route, args]) => route.endsWith('/actions/permissions') && args.enabled === false))
  }
})

test('uses the returned setup run and exact snapshot SHA, waiting for matching per-language analyses', async () => {
  const f = fixture({ configurationDelay: 2 })
  const result = await f.run()
  assert.equal(result.snapshot_sha, SHA)
  assert.equal(result.run_id, 7)
  assert.equal(result.results_count, 2)
  assert.deepEqual(result.languages, [{ language: 'javascript-typescript', analysis_id: 9, results_count: 2 }])
  const [, patch] = f.calls.find(([call]) => call.startsWith('PATCH '))
  assert.equal(patch.runner_type, 'standard')
  assert.equal(patch.state, 'configured')
})

test('missing, failed, stale, reused and unsupported setup results fail without a latest-run fallback', async () => {
  for (const options of [
    { wrongSha: 'c'.repeat(40) }, { conclusion: 'failure' },
    { configuredLanguages: ['python'] }, { missing: true }, { error: 'failed query' },
    { responseStatus: 200 }, { configuredBefore: true }, { customConfig: true },
    { runAttempt: 2 }, { status: 'in_progress' }, { conclusion: 'cancelled' }
  ]) {
    await assert.rejects(fixture(options).run, /does not match|concluded|did not confirm|unavailable|failed|did not return|already exists|custom CodeQL|polling limit/)
  }
})
