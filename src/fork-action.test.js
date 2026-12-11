const assert = require('node:assert/strict')
const test = require('node:test')

const { ensureFork, findExistingFork } = require('./fork-action.js')

const sourceOwner = 'upstream-owner'
const sourceRepo = 'action'
const sourceFullName = `${sourceOwner}/${sourceRepo}`
const destinationOwner = 'actions-org'
const forkName = `${sourceOwner}__${sourceRepo}`
const expectedFullName = `${destinationOwner}/${forkName}`

function makeFork(name, fullName = `${destinationOwner}/${name}`) {
  return {
    id: 123,
    name,
    full_name: fullName,
    html_url: `https://github.com/${fullName}`,
    fork: true,
    owner: { login: destinationOwner },
    parent: { full_name: sourceFullName },
    default_branch: 'main'
  }
}

function makeGithub({ repositories = {}, forks = [], createdFork, getBranch } = {}) {
  const calls = { get: [], listForks: [], createFork: [], getBranch: [] }
  const github = {
    rest: {
      repos: {
        async get(request) {
          calls.get.push(request)
          const repository = repositories[`${request.owner}/${request.repo}`]
          if (!repository) {
            throw Object.assign(new Error('Not Found'), { status: 404 })
          }
          return { data: repository }
        },
        async listForks(request) {
          calls.listForks.push(request)
          return { data: forks }
        },
        async createFork(request) {
          calls.createFork.push(request)
          if (createdFork) repositories[createdFork.full_name] = createdFork
          return { status: 202, data: createdFork }
        },
        async getBranch(request) {
          calls.getBranch.push(request)
          if (getBranch) return getBranch(request)
          return { data: { commit: { sha: 'abc' } } }
        }
      }
    },
    async paginate(method, request) {
      return (await method(request)).data
    }
  }

  return { github, calls }
}

const forkOptions = {
  sourceOwner,
  sourceRepo,
  destinationOwner,
  forkName
}

test('creates a fork with the requested provenance name', async () => {
  const { github, calls } = makeGithub({
    createdFork: makeFork(forkName)
  })

  const result = await ensureFork({ github, ...forkOptions })

  assert.equal(result.full_name, expectedFullName)
  assert.equal(result.isExisting, false)
  assert.deepEqual(calls.createFork, [{
    owner: sourceOwner,
    repo: sourceRepo,
    organization: destinationOwner,
    name: forkName
  }])
})

test('reuses an existing fork with the requested name and parent', async () => {
  const { github, calls } = makeGithub({
    repositories: { [expectedFullName]: makeFork(forkName) },
    forks: [makeFork(forkName)]
  })

  const result = await ensureFork({ github, ...forkOptions })

  assert.equal(result.full_name, expectedFullName)
  assert.equal(result.isExisting, true)
  assert.equal(calls.createFork.length, 0)
})

test('refuses to choose between the requested fork and another existing fork', async () => {
  const { github } = makeGithub({
    repositories: { [expectedFullName]: makeFork(forkName) },
    forks: [makeFork(forkName), makeFork('legacy-action')]
  })

  await assert.rejects(
    findExistingFork({ github, ...forkOptions }),
    /Found multiple forks/
  )
})

test('rejects a name collision with a non-fork or unrelated fork', async () => {
  const collision = {
    ...makeFork(forkName),
    parent: { full_name: 'another-owner/action' }
  }
  const { github, calls } = makeGithub({
    repositories: { [expectedFullName]: collision }
  })

  await assert.rejects(
    ensureFork({ github, ...forkOptions }),
    /not a GitHub fork of/
  )
  assert.equal(calls.createFork.length, 0)
})

test('propagates GitHub errors other than a missing repository', async () => {
  const { github } = makeGithub()
  const error = Object.assign(new Error('Forbidden'), { status: 403 })
  github.rest.repos.get = async () => {
    throw error
  }

  await assert.rejects(
    findExistingFork({ github, ...forkOptions }),
    caught => caught === error
  )
})

test('reuses a legacy fork name instead of creating a duplicate', async () => {
  const legacyFork = makeFork('action')
  const legacyFullName = `${destinationOwner}/action`
  const { github, calls } = makeGithub({
    repositories: { [legacyFullName]: legacyFork },
    forks: [legacyFork]
  })

  const result = await ensureFork({ github, ...forkOptions })

  assert.equal(result.full_name, legacyFullName)
  assert.equal(result.isExisting, true)
  assert.equal(calls.createFork.length, 0)
})

test('refuses to choose between multiple existing forks in the destination', async () => {
  const { github, calls } = makeGithub({
    forks: [makeFork('action'), makeFork('another-action')]
  })

  await assert.rejects(
    findExistingFork({ github, ...forkOptions }),
    /Found multiple forks/
  )
  assert.equal(calls.createFork.length, 0)
})

test('rejects an API response that silently changes the requested name', async () => {
  const { github, calls } = makeGithub({
    createdFork: makeFork(`${forkName}-1`)
  })

  await assert.rejects(
    ensureFork({ github, ...forkOptions }),
    /instead of the requested fork/
  )
  assert.equal(calls.createFork.length, 1)
})

test('rejects overlong new fork names without creating a repository', async () => {
  const { github, calls } = makeGithub()

  await assert.rejects(
    ensureFork({
      github,
      ...forkOptions,
      forkName: 'a'.repeat(101)
    }),
    /100-character repository-name limit/
  )
  assert.equal(calls.get.length, 0)
  assert.equal(calls.createFork.length, 0)
})

test('reuses a legacy fork even when the new generated name is too long', async () => {
  const legacyFork = makeFork('action')
  const { github, calls } = makeGithub({
    repositories: { [legacyFork.full_name]: legacyFork },
    forks: [legacyFork]
  })

  const result = await ensureFork({ github, ...forkOptions, forkName: 'a'.repeat(101) })

  assert.equal(result.full_name, legacyFork.full_name)
  assert.equal(calls.createFork.length, 0)
})

test('waits for repository metadata and default branch after an accepted request', async () => {
  const { github, calls } = makeGithub({ createdFork: makeFork(forkName) })
  const get = github.rest.repos.get
  let checks = 0
  github.rest.repos.get = async request => {
    if (calls.createFork.length > 0 && checks++ === 0) {
      throw Object.assign(new Error('Not Found'), { status: 404 })
    }
    return get(request)
  }
  let branchChecks = 0
  github.rest.repos.getBranch = async () => {
    if (branchChecks++ === 0) throw Object.assign(new Error('Not ready'), { status: 409 })
    return { data: { commit: { sha: 'abc' } } }
  }
  const waits = []

  const result = await ensureFork({ github, ...forkOptions, sleep: async ms => waits.push(ms) })

  assert.equal(result.full_name, expectedFullName)
  assert.deepEqual(waits, [10000, 10000])
  assert.equal(calls.createFork.length, 1)
})

test('times out rather than reporting success when git objects never become ready', async () => {
  const { github, calls } = makeGithub({
    createdFork: makeFork(forkName),
    getBranch: async () => { throw Object.assign(new Error('Not ready'), { status: 404 }) }
  })
  const waits = []

  await assert.rejects(
    ensureFork({ github, ...forkOptions, sleep: async ms => waits.push(ms) }),
    /not ready after five minutes/
  )
  assert.equal(waits.length, 30)
  assert.equal(calls.createFork.length, 1)
})

test('fails immediately on readiness authorization errors', async () => {
  const { github } = makeGithub({
    createdFork: makeFork(forkName),
    getBranch: async () => { throw Object.assign(new Error('Forbidden'), { status: 403 }) }
  })
  let sleeps = 0

  await assert.rejects(
    ensureFork({ github, ...forkOptions, sleep: async () => { sleeps++ } }),
    /Forbidden/
  )
  assert.equal(sleeps, 0)
})

test('rejects a fork whose parent or identity changes while waiting', async () => {
  const fork = makeFork(forkName)
  const { github, calls } = makeGithub({ createdFork: fork })
  const get = github.rest.repos.get
  github.rest.repos.get = async request => {
    const response = await get(request)
    if (calls.createFork.length) response.data = { ...response.data, id: 999 }
    return response
  }
  await assert.rejects(
    ensureFork({ github, ...forkOptions, sleep: async () => {} }),
    /changed identity/
  )
})

test('rejects a fork with an unrelated parent after creation', async () => {
  const { github, calls } = makeGithub({ createdFork: makeFork(forkName) })
  const get = github.rest.repos.get
  github.rest.repos.get = async request => {
    const response = await get(request)
    if (calls.createFork.length) {
      response.data = { ...response.data, parent: { full_name: 'other/action' } }
    }
    return response
  }
  await assert.rejects(
    ensureFork({ github, ...forkOptions, sleep: async () => {} }),
    /not a GitHub fork of/
  )
})

test('rejects an accepted fork response without an identity', async () => {
  const { github } = makeGithub({ createdFork: { ...makeFork(forkName), id: undefined } })
  await assert.rejects(
    ensureFork({ github, ...forkOptions, sleep: async () => {} }),
    /valid repository identity/
  )
})

test('rejects incomplete source or destination before making GitHub calls', async () => {
  const { github, calls } = makeGithub()
  await assert.rejects(
    ensureFork({ github, ...forkOptions, destinationOwner: '' }),
    /Missing required fork input: destinationOwner/
  )
  assert.equal(calls.get.length, 0)
  assert.equal(calls.createFork.length, 0)
})
