const assert = require('node:assert/strict')
const test = require('node:test')

const startAndWaitCodeQL = require('./start-and-wait-codeql.js')
const HEAD_SHA = '0123456789abcdef0123456789abcdef01234567'
const OLD_SHA = 'fedcba9876543210fedcba9876543210fedcba98'

function createGitHubMock({runs, jobs}) {
  const requests = []
  return {
    requests,
    github: {
      request: async (route, parameters) => {
        requests.push({route, parameters})
        if (route === 'GET /repos/{owner}/{repo}/git/ref/{ref}') {
          return {data: {object: {sha: HEAD_SHA}}}
        }
        if (route === 'POST /repos/{owner}/{repo}/actions/workflows/{workflow_id}/dispatches') {
          return {status: 204}
        }
        if (route === 'GET /repos/{owner}/{repo}/actions/workflows/{workflow_id}/runs') {
          return {data: {workflow_runs: runs}}
        }
        if (route === 'GET /repos/{owner}/{repo}/actions/runs/{run_id}') {
          return {data: {
            id: parameters.run_id,
            name: 'CodeQL',
            status: 'completed',
            conclusion: 'failure',
            html_url: 'https://example.test/run/123'
          }}
        }
        if (route === 'GET /repos/{owner}/{repo}/actions/runs/{run_id}/jobs') {
          return {data: {jobs}}
        }
        throw new Error(`Unexpected request: ${route}`)
      }
    }
  }
}

test('waits for the run matching dispatch ID, workflow, ref, and revision', async () => {
  const {github, requests} = createGitHubMock({
    runs: [
      {id: 100, display_title: 'CodeQL scan request 456', event: 'workflow_dispatch', head_branch: 'main', head_sha: HEAD_SHA},
      {id: 101, display_title: 'CodeQL scan request 123', event: 'workflow_dispatch', head_branch: 'main', head_sha: OLD_SHA},
      {id: 102, display_title: 'CodeQL scan request 123', event: 'workflow_dispatch', head_branch: 'other', head_sha: HEAD_SHA},
      {id: 103, display_title: 'CodeQL scan request 123', event: 'workflow_dispatch', head_branch: 'main', head_sha: HEAD_SHA}
    ],
    jobs: [
      {name: 'Analyze (javascript)', status: 'completed', conclusion: 'success'},
      {name: 'Analyze (python)', status: 'completed', conclusion: 'failure'}
    ]
  })

  const result = await startAndWaitCodeQL({
    github,
    owner: 'fork-owner',
    repo: 'action',
    path: '.github/workflows/codeql-analysis.yml',
    ref: 'main',
    languages: ['javascript', 'python'],
    correlationId: '123',
    sleep: async () => {}
  })

  assert.deepEqual(result, {
    scanResult: 0,
    run_id: 103,
    run_url: 'https://example.test/run/123',
    ref: 'refs/heads/main',
    head_sha: HEAD_SHA,
    scanStatus: 'partial',
    languageResults: [
      {language: 'javascript', status: 'success'},
      {language: 'python', status: 'failure'}
    ]
  })
  const dispatch = requests.find(request => request.route.startsWith('POST '))
  assert.equal(dispatch.parameters.inputs.request_id, '123')
  assert.equal(dispatch.parameters.workflow_id, 'codeql-analysis.yml')
  const waitedForRun = requests.find(request =>
    request.route.includes('/actions/runs/{run_id}') && !request.route.endsWith('/jobs')
  )
  assert.equal(waitedForRun.parameters.run_id, 103)
})

test('fails closed when the dispatch has no matching run', async () => {
  const {github} = createGitHubMock({
    runs: [{
      id: 100,
      display_title: 'CodeQL scan request 999',
      event: 'workflow_dispatch',
      head_branch: 'main',
      head_sha: 'revision-123'
    }],
    jobs: []
  })

  await assert.rejects(
    () => startAndWaitCodeQL({
      github,
      owner: 'fork-owner',
      repo: 'action',
      path: 'codeql-analysis.yml',
      ref: 'main',
      languages: ['javascript'],
      correlationId: '123',
      sleep: async () => {}
    }),
    /No CodeQL run matched request \[123\]/
  )
})

test('requires a correlation ID before dispatching', async () => {
  let dispatched = false
  const github = {
    request: async () => {
      dispatched = true
      throw new Error('unexpected request')
    }
  }

  await assert.rejects(
    () => startAndWaitCodeQL({
      github,
      owner: 'fork-owner',
      repo: 'action',
      path: 'codeql-analysis.yml',
      ref: 'main',
      languages: ['javascript'],
      correlationId: ''
    }),
    /request workflow run ID is required/
  )
  assert.equal(dispatched, false)
})
