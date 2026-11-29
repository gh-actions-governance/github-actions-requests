const MAX_REPOSITORY_NAME_LENGTH = 100

function normalizeFullName(fullName) {
  return String(fullName || '').toLowerCase()
}

function validateForkName(forkName) {
  if (typeof forkName !== 'string' || forkName.length === 0) {
    throw new Error('The requested fork name must not be empty.')
  }
  if (forkName.length > MAX_REPOSITORY_NAME_LENGTH) {
    throw new Error(
      `The requested fork name [${forkName}] exceeds GitHub's ${MAX_REPOSITORY_NAME_LENGTH}-character repository-name limit.`
    )
  }
}

function assertForkOf(repository, sourceFullName, destinationFullName) {
  if (
    !repository?.fork ||
    normalizeFullName(repository.parent?.full_name) !==
      normalizeFullName(sourceFullName)
  ) {
    throw new Error(
      `Refusing to reuse [${destinationFullName}]: it is not a GitHub fork of [${sourceFullName}].`
    )
  }
  return repository
}

async function getRepositoryIfExists(github, owner, repo) {
  try {
    const { data } = await github.rest.repos.get({ owner, repo })
    return data
  } catch (error) {
    if (error?.status === 404) {
      return null
    }
    throw error
  }
}

async function findExistingFork({
  github,
  sourceOwner,
  sourceRepo,
  destinationOwner,
  forkName
}) {
  validateForkName(forkName)

  const sourceFullName = `${sourceOwner}/${sourceRepo}`
  const expectedFullName = `${destinationOwner}/${forkName}`
  const namedRepository = await getRepositoryIfExists(
    github,
    destinationOwner,
    forkName
  )

  if (namedRepository) {
    assertForkOf(namedRepository, sourceFullName, expectedFullName)
  }

  const forks = await github.paginate(github.rest.repos.listForks, {
    owner: sourceOwner,
    repo: sourceRepo,
    per_page: 100
  })
  const destinationForks = forks.filter(
    fork =>
      normalizeFullName(fork.owner?.login) ===
      normalizeFullName(destinationOwner)
  )

  if (destinationForks.length > 1) {
    const names = destinationForks.map(fork => fork.full_name).join(', ')
    throw new Error(
      `Found multiple forks of [${sourceFullName}] in [${destinationOwner}]: ${names}. Refusing to choose one.`
    )
  }

  if (namedRepository) {
    const listedFork = destinationForks[0]
    if (
      listedFork &&
      normalizeFullName(listedFork.full_name) !==
        normalizeFullName(namedRepository.full_name)
    ) {
      throw new Error(
        `Found multiple forks of [${sourceFullName}] in [${destinationOwner}]: ${namedRepository.full_name}, ${listedFork.full_name}. Refusing to choose one.`
      )
    }
    return namedRepository
  }

  if (destinationForks.length === 0) {
    return null
  }

  const existing = destinationForks[0]
  const repository = await getRepositoryIfExists(
    github,
    destinationOwner,
    existing.name
  )
  if (!repository) {
    throw new Error(
      `The existing fork [${existing.full_name}] could not be loaded from GitHub.`
    )
  }

  return assertForkOf(repository, sourceFullName, existing.full_name)
}

async function ensureFork(options) {
  const {
    github,
    sourceOwner,
    sourceRepo,
    destinationOwner,
    forkName
  } = options
  const existing = await findExistingFork(options)

  if (existing) {
    return { ...existing, isExisting: true }
  }

  const response = await github.rest.repos.createFork({
    owner: sourceOwner,
    repo: sourceRepo,
    organization: destinationOwner,
    name: forkName
  })
  const created = response.data
  const expectedFullName = `${destinationOwner}/${forkName}`

  if (
    normalizeFullName(created.full_name) !==
    normalizeFullName(expectedFullName)
  ) {
    throw new Error(
      `GitHub returned [${created.full_name}] instead of the requested fork [${expectedFullName}]. Refusing to continue with an unexpected repository name.`
    )
  }
  if (!created.fork) {
    throw new Error(
      `GitHub returned [${created.full_name}] without marking it as a fork.`
    )
  }

  return { ...created, isExisting: false }
}

module.exports = { ensureFork, findExistingFork }
