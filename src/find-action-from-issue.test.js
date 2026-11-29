const assert = require('node:assert/strict')
const test = require('node:test')

const findActionFromIssue = require('./find-action-from-issue.js')

async function findAction({ uses, repository, repositoryError }) {
  const outputs = {}
  const failures = []
  const repositoryRequests = []
  const github = {
    rest: {
      issues: {
        async get() {
          return { data: { body: `uses: ${uses}` } }
        }
      },
      repos: {
        async get(request) {
          repositoryRequests.push(request)
          if (repositoryError) {
            throw repositoryError
          }
          return { data: repository ? { full_name: repository } : {} }
        }
      }
    }
  }
  const core = {
    setOutput(name, value) { outputs[name] = String(value) },
    setFailed(message) { failures.push(message) }
  }
  const originalLog = console.log
  console.log = () => {}
  try {
    let result
    let error
    try {
      result = await findActionFromIssue({
        github,
        core,
        owner: 'request-owner',
        repo: 'requests',
        issue_number: 1
      })
    } catch (caught) {
      error = caught
    }
    return { result, error, outputs, failures, repositoryRequests }
  } finally {
    console.log = originalLog
  }
}

test('keeps normal repository names unchanged', async () => {
  const result = await findAction({
    uses: 'fixture-owner/local-action',
    repository: 'fixture-owner/local-action'
  })

  assert.deepEqual(result.result, { result: 0, action: 'fixture-owner/local-action' })
  assert.deepEqual(result.outputs, {
    request_owner: 'request-owner',
    request_repo: 'requests',
    request_issue: '1',
    action: 'fixture-owner/local-action',
    owner: 'fixture-owner',
    name: 'local-action',
    fork_name: 'fixture-owner__local-action'
  })
  assert.deepEqual(result.repositoryRequests, [{ owner: 'fixture-owner', repo: 'local-action' }])
  assert.deepEqual(result.failures, [])
})

test('uses the canonical repository while preserving action subpath and ref', async () => {
  const result = await findAction({
    uses: 'old-owner/old-repo/subdir/action@v2',
    repository: 'new-owner/new-repo'
  })

  assert.deepEqual(result.result, { result: 0, action: 'new-owner/new-repo/subdir/action@v2' })
  assert.equal(result.outputs.action, 'new-owner/new-repo/subdir/action@v2')
  assert.equal(result.outputs.owner, 'new-owner')
  assert.equal(result.outputs.name, 'new-repo')
  assert.equal(result.outputs.fork_name, 'new-owner__new-repo')
  assert.deepEqual(result.repositoryRequests, [{ owner: 'old-owner', repo: 'old-repo' }])
  assert.deepEqual(result.failures, [])
})

test('fails explicitly when the canonical repository cannot be resolved', async () => {
  const result = await findAction({
    uses: 'old-owner/old-repo',
    repositoryError: new Error('Not Found')
  })

  assert.match(result.error.message, /Could not resolve action repository \[old-owner\/old-repo\]: Not Found/)
  assert.deepEqual(result.outputs, {
    request_owner: 'request-owner',
    request_repo: 'requests',
    request_issue: '1'
  })
})

test('fails when the repository lookup has no canonical name', async () => {
  const result = await findAction({
    uses: 'old-owner/old-repo'
  })

  assert.match(result.error.message, /did not return a canonical full name/)
  assert.deepEqual(result.outputs, {
    request_owner: 'request-owner',
    request_repo: 'requests',
    request_issue: '1'
  })
})
