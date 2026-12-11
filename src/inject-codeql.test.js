const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const injectCodeQL = require('./inject-codeql.js')

const sourceCommit = 'a'.repeat(40)
const scanCommit = 'b'.repeat(40)

function createGitHubMock({
  forkCommit = sourceCommit,
  refCommit = sourceCommit,
  finalForkCommit = scanCommit
} = {}) {
  let forkBranchReads = 0
  let mutationCalls = 0
  let fileWrites = 0
  const github = {
    rest: {
      repos: {
        get: async () => ({
          data: {
            default_branch: 'main',
            fork: true,
            parent: {full_name: 'upstream/action', default_branch: 'main'}
          }
        }),
        getBranch: async ({owner}) => {
          if (owner === 'upstream') {
            return {data: {commit: {sha: sourceCommit}}}
          }
          forkBranchReads += 1
          return {
            data: {
              commit: {sha: forkBranchReads === 1 ? forkCommit : finalForkCommit}
            }
          }
        },
        createOrUpdateFileContents: async () => {
          fileWrites += 1
          return {data: {commit: {sha: scanCommit}}}
        }
      }
    },
    request: async () => ({data: {object: {sha: refCommit}}}),
    graphql: async () => {
      mutationCalls += 1
      return {data: {createCommitOnBranch: {commit: {oid: 'c'.repeat(40)}}}}
    }
  }

  return {
    github,
    mutationCount: () => mutationCalls,
    fileWriteCount: () => fileWrites
  }
}

async function withCodeQLTemplate(run) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'inject-codeql-test-'))
  const originalWorkspace = process.env.GITHUB_WORKSPACE
  try {
    fs.writeFileSync(
      path.join(workspace, 'codeql-analysis.yml'),
      "language: [ 'cpp', 'csharp', 'go', 'java', 'javascript', 'python' ]\n"
    )
    process.env.GITHUB_WORKSPACE = workspace
    return await run()
  } finally {
    if (originalWorkspace === undefined) delete process.env.GITHUB_WORKSPACE
    else process.env.GITHUB_WORKSPACE = originalWorkspace
    fs.rmSync(workspace, {recursive: true, force: true})
  }
}

test('does not delete existing fork workflows without a CodeQL-supported language', async () => {
  let repositoryRead = false
  const github = {
    rest: {
      repos: {
        get: async () => {
          repositoryRead = true
          return { data: { default_branch: 'main' } }
        }
      }
    }
  }

  await assert.rejects(
    () => injectCodeQL({ github, owner: 'fork-owner', repo: 'action', languages: { Shell: 100 } }),
    /did not detect any CodeQL-supported languages/
  )
  assert.equal(repositoryRead, false)
})

test('verifies the sandbox fork is at the upstream source revision before injection', async () => {
  await withCodeQLTemplate(async () => {
    const mock = createGitHubMock()
    const result = await injectCodeQL({
      github: mock.github,
      owner: 'sandbox',
      repo: 'action',
      languages: {JavaScript: 100},
      sleep: async () => {}
    })

    assert.equal(result.sourceCommit, sourceCommit)
    assert.equal(result.scanCommit, scanCommit)
    assert.equal(mock.mutationCount(), 1)
    assert.equal(mock.fileWriteCount(), 1)
  })
})

test('fails before changing a stale sandbox fork', async () => {
  await withCodeQLTemplate(async () => {
    const mock = createGitHubMock({forkCommit: 'f'.repeat(40)})

    await assert.rejects(
      () => injectCodeQL({
        github: mock.github,
        owner: 'sandbox',
        repo: 'action',
        languages: {JavaScript: 100},
        sleep: async () => {}
      }),
      /is not at the current source revision/
    )
    assert.equal(mock.mutationCount(), 0)
    assert.equal(mock.fileWriteCount(), 0)
  })
})

test('fails if the fork changes after source verification and before injection', async () => {
  await withCodeQLTemplate(async () => {
    const mock = createGitHubMock({refCommit: 'f'.repeat(40)})

    await assert.rejects(
      () => injectCodeQL({
        github: mock.github,
        owner: 'sandbox',
        repo: 'action',
        languages: {JavaScript: 100},
        sleep: async () => {}
      }),
      /changed from source revision/
    )
    assert.equal(mock.mutationCount(), 0)
    assert.equal(mock.fileWriteCount(), 0)
  })
})

test('fails if the fork changes while installing the CodeQL workflow', async () => {
  await withCodeQLTemplate(async () => {
    const mock = createGitHubMock({finalForkCommit: 'd'.repeat(40)})

    await assert.rejects(
      () => injectCodeQL({
        github: mock.github,
        owner: 'sandbox',
        repo: 'action',
        languages: {JavaScript: 100},
        sleep: async () => {}
      }),
      /changed while installing the CodeQL workflow/
    )
    assert.equal(mock.fileWriteCount(), 1)
  })
})
