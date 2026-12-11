const path = require('node:path').posix

const FILES = {
  'package.json': ['npm', false],
  'package-lock.json': ['npm', true],
  'npm-shrinkwrap.json': ['npm', true],
  'yarn.lock': ['npm', true],
  'pnpm-lock.yaml': ['npm', true],
  'bun.lock': ['bun', false],
  'bun.lockb': ['bun', false],
  'requirements.txt': ['pip', true],
  'setup.py': ['pip', false],
  'setup.cfg': ['pip', false],
  'pyproject.toml': ['pip', false],
  'poetry.lock': ['pip', true],
  'Pipfile': ['pip', false],
  'Pipfile.lock': ['pip', true],
  'uv.lock': ['pip', true],
  'Gemfile': ['rubygems', false],
  'Gemfile.lock': ['rubygems', true],
  'go.mod': ['go', false],
  'go.sum': ['go', true],
  'Cargo.toml': ['cargo', false],
  'Cargo.lock': ['cargo', true],
  'composer.json': ['composer', false],
  'composer.lock': ['composer', true],
  'packages.lock.json': ['nuget', true],
  'packages.config': ['nuget', false],
  'pom.xml': ['maven', false],
  'build.gradle': ['gradle', false],
  'build.gradle.kts': ['gradle', false],
  'gradle.lockfile': ['gradle', true],
  'pubspec.yaml': ['pub', false],
  'pubspec.lock': ['pub', true],
  'Package.swift': ['swift', false],
  'Package.resolved': ['swift', false]
}

function dependencyFile(file) {
  if (typeof file !== 'string' || file.includes('\\') || file.startsWith('/')
      || file.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Invalid tracked dependency path')
  }
  const definition = FILES[path.basename(file)]
  return definition ? { path: file, ecosystem: definition[0], lockfile: definition[1] } : null
}

function npmPackages(text) {
  const lock = JSON.parse(text)
  const packages = new Set()
  function add(name, version) {
    if (typeof name !== 'string' || !name || typeof version !== 'string'
        || !/^\d+\.\d+\.\d+(?:[-+][\w.+-]+)?$/.test(version)) {
      throw new Error('npm lockfile contains an unresolved package identity')
    }
    packages.add(`pkg:npm/${name}@${version}`)
  }
  if (lock.packages && typeof lock.packages === 'object' && !Array.isArray(lock.packages)) {
    for (const [location, entry] of Object.entries(lock.packages)) {
      if (!location) continue
      if (!entry || entry.link) throw new Error('Linked/workspace packages need additional coverage verification')
      const name = entry.name || location.split('node_modules/').at(-1)
      add(name, entry.version)
    }
  } else if (lock.lockfileVersion === 1 && lock.dependencies && typeof lock.dependencies === 'object') {
    function walk(dependencies, depth = 0) {
      if (depth > 100) throw new Error('npm lockfile nesting exceeds the coverage limit')
      for (const [name, entry] of Object.entries(dependencies)) {
        add(name, entry?.version)
        if (entry.dependencies) walk(entry.dependencies, depth + 1)
      }
    }
    walk(lock.dependencies)
  } else {
    throw new Error('Unsupported npm lockfile structure')
  }
  if (!packages.size) throw new Error('An empty lockfile cannot establish package coverage')
  return [...packages].sort()
}

async function inventoryDependencies(entries, readBlob) {
  const files = entries.map(entry => ({ entry, file: dependencyFile(entry.path) })).filter(item => item.file)
  if (files.length > 200) throw new Error('Dependency inventory exceeds 200 tracked manifests/lockfiles')
  const manifests = []
  for (const { entry, file } of files) {
    const record = { ...file, blob_sha: entry.sha, expected_packages: [], resolution: 'unverified' }
    if (!['100644', '100755'].includes(entry.mode)) {
      record.reason = 'Symlink/submodule dependency files are not materialized'
    } else if (['package-lock.json', 'npm-shrinkwrap.json'].includes(path.basename(file.path))) {
      try {
        record.expected_packages = npmPackages(await readBlob(entry))
        record.resolution = 'resolved'
      } catch (error) {
        record.reason = error.message
      }
    } else {
      record.reason = 'No exact package inventory parser for this file'
    }
    manifests.push(record)
  }
  const submodules = entries.filter(entry => entry.mode === '160000').map(entry => entry.path)
  return { manifests, submodules, expected_packages: [...new Set(manifests.flatMap(file => file.expected_packages))].sort() }
}

async function githubInventory({ github, owner, repo, expectedSha, deadline = Date.now() + 300000, now = Date.now }) {
  function args() {
    const remaining = deadline - now()
    if (remaining <= 0) throw new Error('Dependency inventory observation deadline exceeded')
    return { owner, repo, request: { timeout: Math.min(15000, remaining) } }
  }
  const { data: commit } = await github.rest.git.getCommit({ ...args(), commit_sha: expectedSha })
  if (commit.sha !== expectedSha || !commit.tree?.sha) throw new Error('Dependency inventory commit did not match the snapshot')
  const { data } = await github.rest.git.getTree({ ...args(), tree_sha: commit.tree.sha, recursive: 'true' })
  if (data.truncated !== false || !Array.isArray(data.tree)) throw new Error('Dependency tree was incomplete')
  return inventoryDependencies(data.tree.filter(entry => entry.type !== 'tree'), async entry => {
    const { data: blob } = await github.rest.git.getBlob({ ...args(), file_sha: entry.sha })
    if (blob.sha !== entry.sha || blob.encoding !== 'base64' || !Number.isSafeInteger(blob.size) || blob.size > 2_000_000) {
      throw new Error('Dependency blob was unavailable or exceeded the 2 MB coverage limit')
    }
    return Buffer.from(blob.content, 'base64').toString('utf8')
  })
}

function graphCoverage(inventory, document) {
  const sbom = document.sbom || document
  if (!Array.isArray(sbom.packages) || typeof sbom.spdxVersion !== 'string') throw new Error('Invalid GitHub SBOM')
  const observed = new Set()
  for (const pkg of sbom.packages) {
    for (const ref of pkg.externalRefs || []) {
      if (ref.referenceType === 'purl' && typeof ref.referenceLocator === 'string') {
        observed.add(decodeURIComponent(ref.referenceLocator.split(/[?#]/)[0]))
      }
    }
  }
  const missing = inventory.expected_packages.filter(pkg => !observed.has(pkg))
  const unresolved = [...(inventory.submodules || []).map(file => `${file} (submodule not materialized)`),
    ...inventory.manifests.filter(file => file.resolution !== 'resolved'
    && (file.lockfile || !inventory.manifests.some(other =>
      other.resolution === 'resolved' && path.dirname(other.path) === path.dirname(file.path)
      && other.ecosystem === file.ecosystem))).map(file => file.path)]
  return {
    status: !inventory.manifests.length ? 'no-recognized-manifests'
      : missing.length ? 'missing-packages' : unresolved.length ? 'partial' : 'corroborated',
    expected_package_count: inventory.expected_packages.length,
    observed_package_count: observed.size,
    missing_packages: missing, unverified_paths: unresolved,
    sbom_created_at: sbom.creationInfo?.created || null,
    limitation: 'Graph contents corroborate dependencies, not advisory completion or a SHA-bound scan'
  }
}

module.exports = { dependencyFile, inventoryDependencies, githubInventory, graphCoverage }
