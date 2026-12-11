const assert = require('node:assert/strict')
const test = require('node:test')
const runScans = require('./run-security-test-scans.js')
const startCodeQL = require('./start-and-wait-codeql.js')
const getCodeQL = require('./get-codeql-results.js')

test('isolated scan uses real correlated helpers with branch-only REST run data and delayed analyses', async () => {
  const sha = 'b'.repeat(40)
  const outputs = {}
  let dispatched = false
  let analysisReads = 0
  const run = {
    id: 7, head_sha: sha, head_branch: 'main', event: 'workflow_dispatch',
    run_attempt: 1, display_title: 'CodeQL scan request 123-1',
    name: 'CodeQL', status: 'completed', conclusion: 'success',
    html_url: 'https://github.com/disposable/security-test-42-123-1/actions/runs/7'
  }
  const github = {
    rest: {
      repos: { getBranch: async () => ({ data: { commit: { sha } } }) },
      codeScanning: {
        listRecentAnalyses: async args => {
          assert.equal(args.ref, 'refs/heads/main')
          analysisReads++
          return { data: analysisReads === 1 ? [] : [{
            ref: 'refs/heads/main', commit_sha: sha,
            category: 'codeql-request-123-1-attempt-1-javascript',
            results_count: 2, created_at: '2026-01-01T00:00:00Z',
            environment: '{"language":"javascript"}'
          }] }
        }
      }
    },
    paginate: async () => [],
    request: async (route, args) => {
      assert.equal(args.owner, 'disposable')
      assert.equal(args.repo, 'security-test-42-123-1')
      if (route.startsWith('PUT ')) return {}
      if (route.endsWith('/git/ref/{ref}')) return { data: { object: { sha } } }
      if (route.endsWith('/dispatches')) {
        assert.deepEqual(args.inputs, { request_id: '123-1' })
        assert.equal(args.ref, 'main')
        dispatched = true
        return {}
      }
      if (route.endsWith('/actions/workflows/{workflow_id}/runs')) {
        assert.equal(dispatched, true)
        return { data: { workflow_runs: [run] } }
      }
      if (route.endsWith('/actions/runs/{run_id}/jobs')) {
        return { data: { jobs: [{ name: 'Analyze (javascript)', status: 'completed', conclusion: 'success' }] } }
      }
      if (route.endsWith('/actions/runs/{run_id}')) return { data: run }
      throw new Error(`Unexpected API request: ${route}`)
    }
  }
  await runScans({
    github, owner: 'disposable', repo: 'security-test-42-123-1',
    languages: ['javascript'], correlation: '123-1', expectedSha: sha,
    core: { setOutput: (name, value) => { outputs[name] = value }, warning() {} },
    startCodeQL: args => startCodeQL({ ...args, sleep: async () => {} }),
    getCodeQL: args => getCodeQL({ ...args, sleep: async () => {} })
  })
  assert.equal(analysisReads, 2)
  assert.match(outputs.codeql, /2 result/)
  assert.match(outputs.dependabot, /UNVERIFIED readiness/)
})
