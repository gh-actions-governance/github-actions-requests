const assert = require('node:assert/strict')
const test = require('node:test')
const { observeDependabot, CANARY_ADVISORY } = require('./security-test-dependabot.js')
const { inventoryDependencies, githubInventory, graphCoverage } = require('./dependency-inventory.js')
const SHA = 'b'.repeat(40)
const lock = JSON.stringify({ lockfileVersion: 3, packages: {
  '': { name: 'fixture' }, 'node_modules/lodash': { version: '4.17.20' }
} })
const inventory = {
  manifests: [{ path: 'package-lock.json', lockfile: true, ecosystem: 'npm', resolution: 'resolved' }],
  expected_packages: ['pkg:npm/lodash@4.17.20']
}
const sbom = { spdxVersion: 'SPDX-2.3', packages: [{
  externalRefs: [{ referenceType: 'purl', referenceLocator: 'pkg:npm/lodash@4.17.20' }]
}] }
function alert(state = 'open') {
  return { number: 1, state, dependency: { package: { name: 'lodash', ecosystem: 'npm' },
    manifest_path: 'package-lock.json' },
  security_advisory: { ghsa_id: CANARY_ADVISORY, severity: 'high' },
  security_vulnerability: { first_patched_version: { identifier: '4.17.21' } } }
}
function fixture({ pages = [[]], requestError, mutate = false, report = sbom, pending = 0 } = {}) {
  let time = Date.parse('2026-12-11T00:00:00Z')
  let reads = 0
  let branches = 0
  let fetches = 0
  const calls = []
  const github = {
    rest: { repos: { getBranch: async () => ({ data: { commit: {
      sha: mutate && ++branches > 2 ? 'c'.repeat(40) : SHA
    } } }) } },
    request: async (route, args) => {
      calls.push([route, args])
      if (requestError) {
        const error = requestError(route)
        if (error) throw error
      }
      if (route.endsWith('/vulnerability-alerts')) return { status: 204 }
      if (route.endsWith('/generate-report')) return { status: 201, data: {
        sbom_url: 'https://api.github.com/repos/disposable/test/dependency-graph/sbom/fetch-report/report-1'
      } }
      if (++fetches <= pending) return { status: 202 }
      return { status: 302, headers: { location: 'https://example.invalid/signed-sbom' } }
    },
    paginate: async (route, args) => {
      calls.push([route, args])
      return pages[Math.min(reads++, pages.length - 1)]
    }
  }
  return { calls, github, run: overrides => observeDependabot({
    github, owner: 'disposable', repo: 'test', expectedSha: SHA, maxAttempts: 3,
    loadInventory: async () => inventory, download: async () => report,
    now: () => time, sleep: async delay => { time += delay }, ...overrides
  }) }
}

test('inventories pinned npm dependencies and exposes unsupported, linked and symlink coverage', async () => {
  const entries = [
    { path: 'package.json', mode: '100644', sha: '1' },
    { path: 'package-lock.json', mode: '100644', sha: '2' },
    { path: 'nested/yarn.lock', mode: '100644', sha: '3' },
    { path: 'symlink/package-lock.json', mode: '120000', sha: '4' },
    { path: 'linked/package-lock.json', mode: '100644', sha: '5' }
  ]
  const result = await inventoryDependencies(entries, async entry => entry.sha === '5'
    ? '{"packages":{"node_modules/local":{"link":true}}}' : lock)
  assert.deepEqual(result.expected_packages, ['pkg:npm/lodash@4.17.20'])
  const coverage = graphCoverage(result, sbom)
  assert.equal(coverage.status, 'partial')
  assert.deepEqual(coverage.unverified_paths, ['nested/yarn.lock', 'symlink/package-lock.json', 'linked/package-lock.json'])
  assert.equal(result.manifests[4].resolution, 'unverified')
  const missing = graphCoverage(result, { spdxVersion: 'SPDX-2.3', packages: [] })
  assert.deepEqual(missing.missing_packages, ['pkg:npm/lodash@4.17.20'])
})

test('truncated Git trees cannot imply complete dependency coverage', async () => {
  const github = { rest: { git: {
    getCommit: async () => ({ data: { sha: SHA, tree: { sha: 'tree' } } }),
    getTree: async () => ({ data: { truncated: true, tree: [] } })
  } } }
  await assert.rejects(githubInventory({ github, expectedSha: SHA }), /tree was incomplete/)
})

test('empty npm lockfiles and unmaterialized submodules remain unverified', async () => {
  const entries = [
    { path: 'package-lock.json', mode: '100644', sha: 'a' },
    { path: 'nested', mode: '160000', sha: 'b' }
  ]
  const result = await inventoryDependencies(entries, async () => '{"lockfileVersion":3,"packages":{"":{}}}')
  assert.equal(result.manifests[0].resolution, 'unverified')
  assert.deepEqual(result.submodules, ['nested'])
  const coverage = graphCoverage(result, { spdxVersion: 'SPDX-2.3', packages: [] })
  assert.equal(coverage.status, 'partial')
  assert.deepEqual(coverage.unverified_paths, ['nested (submodule not materialized)', 'package-lock.json'])
})

test('polls delayed alerts and async SBOM and preserves detailed state-specific evidence', async () => {
  const f = fixture({ pages: [[], [alert(), { ...alert('auto_dismissed'), number: 2 }]], pending: 1 })
  const result = await f.run()
  assert.equal(result.attempts, 2)
  assert.equal(result.status, 'findings-observed')
  assert.equal(result.readiness, 'unverified')
  assert.equal(result.coverage.status, 'corroborated')
  assert.deepEqual(result.counts, { open: 1, dismissed: 0, auto_dismissed: 1, fixed: 0 })
  assert.equal(result.alerts[0].fixed_version, '4.17.21')
  assert.ok(f.calls.some(([route, args]) => route.endsWith('/alerts') && args.state.includes('dismissed')))
})

test('repeated empty results reach observation limit, never pass even with corroborated graph', async () => {
  const result = await fixture().run()
  assert.equal(result.status, 'no-findings-observed')
  assert.equal(result.readiness, 'unverified')
  assert.equal(result.observation_limit_reached, true)
  assert.equal(result.attempts, 3)
})

test('permission failures and snapshot changes are unavailable, retaining prior observations only as evidence', async () => {
  for (const options of [
    { requestError: () => Object.assign(new Error('forbidden'), { status: 403 }) },
    { mutate: true, pages: [[alert()]] }
  ]) {
    const result = await fixture(options).run()
    assert.equal(result.status, 'unavailable')
    assert.match(result.reason, /forbidden|Snapshot changed/)
  }
})

test('rate-limit waits honor retry-after, but never sleep past the observation deadline', async () => {
  const makeError = () => Object.assign(new Error('limited'), { status: 429,
    response: { headers: { 'retry-after': '600' } } })
  const f = fixture({ requestError: route => route.endsWith('/generate-report') ? makeError() : null })
  const result = await f.run({ deadlineMs: 20000 })
  assert.equal(result.attempts, 1)
  assert.equal(result.observation_limit_reached, true)
  assert.equal(result.errors[0].status, 429)
  assert.equal(result.coverage.status, 'unavailable')
})

test('positive control requires the specific open advisory, package and manifest', async () => {
  for (const candidate of [
    alert(), alert('dismissed'), { ...alert(), dependency: { ...alert().dependency, manifest_path: 'elsewhere/package-lock.json' } }
  ]) {
    const result = await fixture({ pages: [[candidate]] }).run({ positiveControl: true })
    assert.equal(result.positive_control.status, candidate.state === 'open'
      && candidate.dependency.manifest_path === 'package-lock.json' ? 'observed' : 'not-observed')
    assert.equal(result.readiness, 'unverified')
  }
})

test('malformed alerts, missing SBOM packages and unsupported graph coverage cannot be clean', async () => {
  const malformed = await fixture({ pages: [[{ number: 1 }]] }).run()
  assert.equal(malformed.status, 'unavailable')
  const missing = await fixture({ pages: [[alert()]], report: { spdxVersion: 'SPDX-2.3', packages: [] } }).run()
  assert.equal(missing.coverage.status, 'missing-packages')
  assert.equal(missing.observation_limit_reached, true)
  const denied = await fixture({ requestError: route => route.endsWith('/generate-report')
    ? Object.assign(new Error('not found'), { status: 404 }) : null }).run()
  assert.equal(denied.status, 'unavailable')
  assert.equal(denied.counts.open, 0)
})

test('SBOM report identities cannot redirect authenticated API requests to another repository', async () => {
  const f = fixture()
  const original = f.github.request
  f.github.request = async (route, args) => route.endsWith('/generate-report')
    ? { status: 201, data: { sbom_url: 'https://evil.invalid/report' } } : original(route, args)
  const result = await f.run()
  assert.equal(result.status, 'unavailable')
  assert.match(result.reason, /report identity/)
})
