const assert = require('node:assert/strict')
const test = require('node:test')

const getCodeQLResults = require('./get-codeql-results.js')
const HEAD_SHA = '0123456789abcdef0123456789abcdef01234567'
const OLD_SHA = 'fedcba9876543210fedcba9876543210fedcba98'

function createGitHubMock({jobs, analyses, runAttempt = 1, headBranch = 'main'}) {
  const calls = []
  const analysisRequests = []
  const github = {
    request: async (route, parameters) => {
      calls.push({route, parameters})
      if (route === 'GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs') {
        return {data: {workflow_runs: [{
          id: 123,
          display_title: 'CodeQL scan request 123',
          event: 'workflow_dispatch',
          head_branch: headBranch,
          head_sha: HEAD_SHA,
          run_attempt: runAttempt,
          html_url: 'https://example.test/run/123'
        }]}}
      }
      if (route === 'GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs') {
        return {data: {jobs}}
      }
      throw new Error(`Unexpected request: ${route}`)
    },
    rest: {
      codeScanning: {
        listRecentAnalyses: async parameters => {
          analysisRequests.push(parameters)
          return {data: analyses}
        }
      }
    }
  }

  return {github, calls, analysisRequests}
}

test('sums only analyses for successful languages on the correlated revision', async () => {
  const {github, calls, analysisRequests} = createGitHubMock({
    jobs: [
      {name: 'Analyze (javascript)', status: 'completed', conclusion: 'success'},
      {name: 'Analyze (python)', status: 'completed', conclusion: 'success'},
      {name: 'Analyze (java)', status: 'completed', conclusion: 'failure'}
    ],
    analyses: [
      {category: 'codeql-request-456-attempt-1-javascript', ref: 'refs/heads/main', commit_sha: HEAD_SHA, results_count: 40},
      {category: 'codeql-request-123-attempt-1-javascript', ref: 'refs/heads/main', commit_sha: OLD_SHA, results_count: 99},
      {category: 'codeql-request-123-attempt-1-java', ref: 'refs/heads/main', commit_sha: HEAD_SHA, results_count: 77},
      {category: 'codeql-request-123-attempt-1-python', ref: 'refs/heads/old', commit_sha: HEAD_SHA, results_count: 88},
      {category: 'codeql-request-123-attempt-1-javascript', ref: 'refs/heads/main', commit_sha: HEAD_SHA, results_count: 2, created_at: '2026-12-11T12:00:00Z', environment: '"runner":"ubuntu"'},
      {category: 'codeql-request-123-attempt-1-javascript', ref: 'refs/heads/main', commit_sha: HEAD_SHA, results_count: 99, created_at: '2026-12-10T12:00:00Z'},
      {category: 'codeql-request-123-attempt-1-python', ref: 'refs/heads/main', commit_sha: HEAD_SHA, results_count: 3, created_at: '2026-12-11T12:01:00Z', environment: '"runner":"ubuntu"'}
    ]
  })

  const result = await getCodeQLResults({
    github,
    owner: 'fork-owner',
    repo: 'action',
    correlationId: '123',
    sleep: async () => {}
  })

  assert.equal(result.error, null)
  assert.equal(result.results_count, 5)
  assert.equal(result.run_id, 123)
  assert.equal(result.commit_sha, HEAD_SHA)
  assert.equal(result.ref, 'refs/heads/main')
  assert.deepEqual(result.language_results.map(item => item.language), ['javascript', 'python'])
  assert.equal(calls[0].parameters.workflow_id, 'codeql-analysis.yml')
  assert.equal(analysisRequests[0].ref, 'refs/heads/main')
})

test('waits for delayed analyses instead of using stale results', async () => {
  let analysisRequests = 0
  const github = {
    request: async (route) => {
      if (route === 'GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs') {
        return {data: {workflow_runs: [{
          id: 123,
          display_title: 'CodeQL scan request 123',
          event: 'workflow_dispatch',
          head_branch: 'main',
          head_sha: HEAD_SHA,
          run_attempt: 1,
          html_url: 'https://example.test/run/123'
        }]}}
      }
      if (route === 'GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs') {
        return {data: {jobs: [{name: 'Analyze (javascript)', status: 'completed', conclusion: 'success'}]}}
      }
      throw new Error(`Unexpected request: ${route}`)
    },
    rest: {
      codeScanning: {
        listRecentAnalyses: async () => {
          analysisRequests += 1
          return {data: analysisRequests === 1 ? [] : [{
            category: 'codeql-request-123-attempt-1-javascript',
            ref: 'refs/heads/main',
            commit_sha: HEAD_SHA,
            results_count: 0,
            created_at: '2026-12-11T12:00:00Z'
          }]}
        }
      }
    }
  }

  const result = await getCodeQLResults({
    github,
    owner: 'fork-owner',
    repo: 'action',
    correlationId: '123',
    sleep: async () => {}
  })
  assert.equal(result.error, null)
  assert.equal(result.results_count, 0)
  assert.equal(analysisRequests, 2)
})

test('does not report stale or unavailable analyses as zero findings', async () => {
  const {github} = createGitHubMock({
    jobs: [{name: 'Analyze (javascript)', status: 'completed', conclusion: 'success'}],
    analyses: [{
      category: 'codeql-request-999-attempt-1-javascript',
      ref: 'refs/heads/main',
      commit_sha: HEAD_SHA,
      results_count: 0
    }]
  })

  const result = await getCodeQLResults({
    github,
    owner: 'fork-owner',
    repo: 'action',
    correlationId: '123',
    sleep: async () => {}
  })
  assert.equal(result.results_count, null)
  assert.match(result.error, /unavailable for: javascript/)
})

test('reports unavailable when there are no successful language jobs', async () => {
  const {github} = createGitHubMock({
    jobs: [{name: 'Analyze (javascript)', status: 'completed', conclusion: 'failure'}],
    analyses: []
  })

  const result = await getCodeQLResults({
    github,
    owner: 'fork-owner',
    repo: 'action',
    correlationId: '123'
  })
  assert.equal(result.results_count, null)
  assert.match(result.error, /no successful language jobs/)
})

test('reports API failures instead of treating them as empty analysis results', async () => {
  const {github} = createGitHubMock({
    jobs: [{name: 'Analyze (javascript)', status: 'completed', conclusion: 'success'}],
    analyses: []
  })
  github.rest.codeScanning.listRecentAnalyses = async () => {
    throw new Error('API unavailable')
  }

  const result = await getCodeQLResults({
    github,
    owner: 'fork-owner',
    repo: 'action',
    correlationId: '123',
    sleep: async () => {}
  })
  assert.equal(result.results_count, null)
  assert.equal(result.error, 'Could not retrieve CodeQL analyses: API unavailable')
})

test('does not count analyses that report their own errors', async () => {
  const {github} = createGitHubMock({
    jobs: [{name: 'Analyze (javascript)', status: 'completed', conclusion: 'success'}],
    analyses: [{
      category: 'codeql-request-123-attempt-1-javascript',
      ref: 'refs/heads/main',
      commit_sha: HEAD_SHA,
      results_count: 0,
      error: 'SARIF processing failed'
    }]
  })

  const result = await getCodeQLResults({
    github,
    owner: 'fork-owner',
    repo: 'action',
    correlationId: '123',
    sleep: async () => {}
  })
  assert.equal(result.results_count, null)
  assert.match(result.error, /SARIF processing failed/)
})

test('selects analyses from the current CodeQL workflow rerun attempt', async () => {
  const {github} = createGitHubMock({
    runAttempt: 2,
    jobs: [{name: 'Analyze (javascript)', status: 'completed', conclusion: 'success'}],
    analyses: [
      {category: 'codeql-request-123-attempt-1-javascript', ref: 'refs/heads/main', commit_sha: HEAD_SHA, results_count: 99},
      {category: 'codeql-request-123-attempt-2-javascript', ref: 'refs/heads/main', commit_sha: HEAD_SHA, results_count: 2}
    ]
  })

  const result = await getCodeQLResults({
    github,
    owner: 'fork-owner',
    repo: 'action',
    correlationId: '123',
    sleep: async () => {}
  })
  assert.equal(result.error, null)
  assert.equal(result.results_count, 2)
})

test('rejects a correlated workflow run without a usable head branch', async () => {
  const {github} = createGitHubMock({
    headBranch: null,
    jobs: [{name: 'Analyze (javascript)', status: 'completed', conclusion: 'success'}],
    analyses: []
  })

  const result = await getCodeQLResults({
    github,
    owner: 'fork-owner',
    repo: 'action',
    correlationId: '123'
  })
  assert.equal(result.results_count, null)
  assert.match(result.error, /invalid head branch/)
})
