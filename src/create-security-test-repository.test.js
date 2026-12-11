const assert = require('node:assert/strict')
const test = require('node:test')
const { execFileSync } = require('node:child_process')
const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createSnapshotCommit, createSecurityTestRepository } = require('./create-security-test-repository.js')

test('snapshot strips upstream automation, preserves source, and has no upstream history', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'security-test-fixture-'))
  const source = path.join(root, 'source')
  const destination = path.join(root, 'destination')
  mkdirSync(source)
  mkdirSync(destination)
  const gitAt = (directory, bare = false) => (args, input) => execFileSync('git', [
    ...(bare ? [`--git-dir=${directory}`] : []),
    '-c', 'core.fsmonitor=false', '-c', 'init.templateDir=',
    '-c', `core.hooksPath=${path.join(root, 'no-hooks')}`, ...args
  ], {
    cwd: directory, input, encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1' }
  }).trim()
  try {
    const git = gitAt(source)
    git(['init', '--quiet'])
    mkdirSync(path.join(source, '.github', 'workflows'), { recursive: true })
    mkdirSync(path.join(source, '.github', 'codeql'), { recursive: true })
    mkdirSync(path.join(source, 'src', 'fixtures', 'dependabot-canary'), { recursive: true })
    for (const [file, content] of [
      [path.join('.github', 'workflows', 'evil.yml'), 'on: push\n'],
      [path.join('.github', 'dependabot.yml'), 'version: 2\n'],
      [path.join('.github', 'codeql', 'codeql-config.yml'), 'name: untrusted\n'],
      ['action.yml', 'runs:\n  using: node20\n  main: index.js\n'],
      ['index.js', 'throw new Error("must never execute candidate code")\n']
    ]) writeFileSync(path.join(source, file), content)
    for (const name of ['package.json', 'package-lock.json']) {
      writeFileSync(path.join(source, 'src', 'fixtures', 'dependabot-canary', `${name}.fixture`), '{"lockfileVersion":3}')
    }
    git(['add', '.'])
    git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'fixture'])
    const sha = git(['rev-parse', 'HEAD'])
    const localGit = gitAt(destination, true)
    const commit = createSnapshotCommit({
      source: 'fixture/action', sha,
      git(args, input) {
        const adapted = args.map(arg => arg === 'https://github.com/fixture/action.git' ? source : arg)
        return localGit(adapted, input)
      }
    })
    assert.equal(localGit(['rev-list', '--count', commit]), '1')
    assert.deepEqual(localGit(['ls-tree', '-r', '--name-only', commit]).split('\n'), [
      'action.yml', 'index.js', 'src/fixtures/dependabot-canary/package-lock.json.fixture',
      'src/fixtures/dependabot-canary/package.json.fixture'
    ])
    assert.match(localGit(['show', `${commit}:index.js`]), /must never execute/)
    assert.equal(git(['rev-parse', 'HEAD']), sha)
    assert.match(git(['show', 'HEAD:.github/workflows/evil.yml']), /on: push/)
    const canary = createSnapshotCommit({
      source: 'fixture/action', sha, positiveControl: true,
      git: (args, input) => localGit(args.map(arg => arg === 'https://github.com/fixture/action.git' ? source : arg), input)
    })
    assert.equal(localGit(['ls-tree', '-r', '--name-only', canary]), 'package-lock.json\npackage.json')
    assert.equal(localGit(['rev-list', '--count', canary]), '1')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

function mockRepository({ collision = false, pushFailure = false, languages = { JavaScript: 100 } } = {}) {
  const calls = []
  const outputs = {}
  const github = {
    rest: { repos: {
      createInOrg: async args => {
        calls.push(['create', args])
        if (collision) throw new Error('repository already exists')
        return { status: 201, data: { id: 123, full_name: `disposable/${args.name}`, fork: false } }
      },
      update: async args => { calls.push(['update', args]) }
    } },
    request: async (route, args) => { calls.push([route, args]) }
  }
  const gitFactory = (_, env) => (args, input) => {
    calls.push(['git', args, input])
    if (args[0] === 'rev-parse') return 'a'.repeat(40)
    if (args[0] === 'push' && pushFailure) throw new Error('push failed')
    if (args[0] === 'push') assert.ok(env.GIT_CONFIG_VALUE_0.startsWith('AUTHORIZATION: basic '))
    return 'b'.repeat(40)
  }
  return {
    calls, outputs,
    run: () => createSecurityTestRepository({
      github, core: { setOutput: (name, value) => { outputs[name] = value } },
      owner: 'disposable', repo: 'security-test-42-123-1', source: 'fixture/action',
      sha: 'a'.repeat(40), languages, token: 'mock-token', gitFactory
    })
  }
}

test('always creates a new repository, disables Actions before publishing and never deletes remotely', async () => {
  const f = mockRepository()
  await f.run()
  const create = f.calls.findIndex(([call]) => call === 'create')
  const disable = f.calls.findIndex(([call]) => call.includes('/actions/permissions'))
  const push = f.calls.findIndex(([call, args]) => call === 'git' && args[0] === 'push')
  assert.ok(create < disable && disable < push)
  assert.equal(f.calls[disable][1].enabled, false)
  assert.equal(f.outputs.repository, 'security-test-42-123-1')
  assert.equal(f.outputs.snapshot_sha, 'b'.repeat(40))
  assert.equal(f.outputs.languages, '["javascript-typescript"]')
  assert.ok(f.calls.every(([call]) => !call.startsWith('DELETE')))
})

test('collisions and failed publication never reuse, reset, enable or delete a remote repository', async () => {
  const collision = mockRepository({ collision: true })
  await assert.rejects(collision.run, /already exists/)
  assert.equal(collision.outputs.repository, undefined)
  assert.ok(!collision.calls.some(([call, args]) => call === 'git' && args[0] === 'push'))
  const failure = mockRepository({ pushFailure: true })
  await assert.rejects(failure.run, /push failed/)
  assert.equal(failure.outputs.repository, 'security-test-42-123-1')
  assert.equal(failure.outputs.snapshot_sha, undefined)
  assert.ok(!failure.calls.some(([call]) => call === 'update'))
})

test('failed language detection is explicit and does not inject a misleading CodeQL workflow', async () => {
  const f = mockRepository({ languages: null })
  await f.run()
  assert.equal(f.outputs.language_detection, 'unavailable')
  assert.equal(f.outputs.languages, '[]')
  assert.ok(!f.calls.some(([call, args]) => call === 'git' && args[0] === 'hash-object'))
})
