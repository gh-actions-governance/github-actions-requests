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
    name,
    full_name: fullName,
    html_url: `https://github.com/${fullName}`,
    fork: true,
    owner: { login: destinationOwner },
    parent: { full_name: sourceFullName }
  }
}

function makeGithub({ repositories = {}, forks = [], createdFork } = {}) {
  const calls = { get: [], listForks: [], createFork: [] }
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
          return { status: 202, data: createdFork }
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

test('rejects names beyond GitHub repository-name limits before API calls', async () => {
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
