const { execFileSync } = require('node:child_process')
const { mkdtempSync, rmSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { getDefaultSetupLanguages } = require('./security-test-default-setup.js')
const EXCLUDED_PATHS = ['.github/workflows', '.github/dependabot.yml', '.github/dependabot.yaml', '.github/codeql']

function gitRunner(directory, extraEnv = {}) {
  return (args, input) => execFileSync('git', [
    `--git-dir=${directory}`,
    '-c', `core.hooksPath=${path.join(directory, 'no-hooks')}`,
    '-c', 'core.fsmonitor=false',
    '-c', 'init.templateDir=',
    '-c', 'credential.helper=',
    '-c', 'protocol.file.allow=never',
    ...args
  ], {
    cwd: directory,
    env: { ...process.env, ...extraEnv, GIT_TERMINAL_PROMPT: '0' },
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe']
  }).trim()
}

function createSnapshotCommit({ git, source, sha, positiveControl = false }) {
  if (!/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(source)
      || !/^[a-f0-9]{40}$/.test(sha)) throw new Error('Invalid public source identity')
  git(['init', '--bare', '--quiet'])
  git(['fetch', '--quiet', '--depth=1', '--no-tags', '--no-recurse-submodules', `https://github.com/${source}.git`, sha])
  if (git(['rev-parse', 'FETCH_HEAD']) !== sha) throw new Error('Fetched source revision did not match the request')
  if (positiveControl) {
    git(['read-tree', '--empty'])
    for (const file of ['package.json', 'package-lock.json']) {
      const blob = git(['rev-parse', `${sha}:src/fixtures/dependabot-canary/${file}.fixture`])
      git(['update-index', '--add', '--cacheinfo', `100644,${blob},${file}`])
    }
  } else {
    git(['read-tree', sha])
  }
  // Never publish upstream workflows, scheduled updates, or auto-loaded CodeQL configuration.
  git(['rm', '-r', '--cached', '--ignore-unmatch', '--', ...EXCLUDED_PATHS])
  const tree = git(['write-tree'])
  // No parent: old upstream workflows and history cannot be checked out by this workflow.
  return git(['-c', 'user.name=Security test snapshot', '-c', 'user.email=security-test@users.noreply.github.com',
    'commit-tree', tree, '-m', `Isolated security test of ${source}@${sha}`])
}

async function createSecurityTestRepository({ github, core, owner, repo, source, sha, languages, token,
  positiveControl = false, gitFactory = gitRunner }) {
  if (!/^security-test-[1-9]\d*-[1-9]\d*-[1-9]\d*$/.test(repo)
      || !/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(owner || '')) {
    throw new Error('Invalid isolated test repository identity')
  }
  const selected = languages === null ? [] : getDefaultSetupLanguages(languages)
  const directory = mkdtempSync(path.join(tmpdir(), 'action-security-snapshot-'))
  try {
    const git = gitFactory(directory)
    const commit = createSnapshotCommit({ git, source, sha, positiveControl })
    const { data: created, status } = await github.rest.repos.createInOrg({
      org: owner, name: repo, private: false, auto_init: false,
      description: `Disposable security test of ${source}@${sha}; NOT approved`,
      has_issues: false, has_projects: false, has_wiki: false
    })
    if (status !== 201 || !Number.isSafeInteger(created.id) || created.fork
        || created.full_name.toLowerCase() !== `${owner}/${repo}`.toLowerCase()) {
      throw new Error('GitHub did not create the expected new non-fork test repository; refusing to publish source')
    }
    core.setOutput('repository', repo)
    core.setOutput('repository_id', String(created.id))
    await github.request('PUT /repos/{owner}/{repo}/actions/permissions', { owner, repo, enabled: false })
    const push = gitFactory(directory, {
      GIT_CONFIG_COUNT: '1',
      GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
      GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`
    })
    push(['push', '--quiet', `https://github.com/${owner}/${repo}.git`, `${commit}:refs/heads/main`])
    await github.rest.repos.update({ owner, repo, default_branch: 'main' })
    core.setOutput('snapshot_sha', commit)
    core.setOutput('languages', JSON.stringify(selected))
    core.setOutput('language_detection', languages === null ? 'unavailable' : 'success')
    core.setOutput('excluded_paths', JSON.stringify(EXCLUDED_PATHS))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

module.exports = { createSecurityTestRepository, createSnapshotCommit, EXCLUDED_PATHS }
