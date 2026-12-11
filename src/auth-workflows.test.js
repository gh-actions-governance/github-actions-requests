const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const workflows = path.join(__dirname, '..', '.github', 'workflows')
const read = name => readFileSync(path.join(workflows, name), 'utf8')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor

function step(workflow, name) {
  const start = workflow.indexOf(`name: ${name}`)
  assert.notEqual(start, -1, `Missing step ${name}`)
  const next = workflow.slice(start).search(/\n    - (?:name:|uses:|id:)/)
  return next < 0 ? workflow.slice(start) : workflow.slice(start, start + next)
}

test('sandbox tokens are explicitly restricted and never used for request comments', () => {
  const scan = read('issue-labeled-as-security-scan.yml')
  const dependabot = read('dependabot-alerts.yml')
  const signoff = read('final-signoff.yml')
  const scanTokens = [...scan.matchAll(/name: Create sandbox token[\s\S]*?(?=\n\s+- (?:uses:|name:))/g)]
  assert.equal(scanTokens.length, 2)
  for (const [token] of scanTokens) {
    assert.match(token, /owner: \$\{\{ env\.FORK_OWNER \}\}/)
    assert.match(token, /repositories: \$\{\{ needs\.fork-action-test\.outputs\.repo_name \}\}/)
    assert.match(token, /permission-/)
  }
  assert.match(step(dependabot, 'Create sandbox token'), /repositories: \$\{\{ steps\.fork\.outputs\.repo_name \}\}/)
  assert.match(step(dependabot, 'Find existing fork'), /github-token: \$\{\{ secrets\.GH_TOKEN \}\}/)
  assert.match(step(dependabot, 'Get resuls from Dependabot scan'), /github-token: \$\{\{ steps\.sandbox-token\.outputs\.token \}\}/)
  assert.doesNotMatch(step(dependabot, 'Report Dependabot results'), /github-token:/)
  assert.doesNotMatch(step(signoff, 'Report back to user'), /github-token:/)
  assert.match(step(signoff, 'Fork the action repository'), /github-token: \$\{\{ secrets\.GH_TOKEN \}\}/)
  assert.match(scan, /timeout-minutes: 50/)
})

test('Dependabot sandbox script returns results without posting, and propagates API errors', async () => {
  const text = step(read('dependabot-alerts.yml'), 'Get resuls from Dependabot scan')
  const match = text.match(/script: \|\s*\n([\s\S]*?)\n      env:/)
  assert.ok(match)
  const run = new AsyncFunction('github', 'core', 'require', 'process', match[1])
  const outputs = {}
  const core = { setOutput: (name, value) => { outputs[name] = value } }
  const process = { env: { FORK_OWNER: 'sandbox', FORK_REPO: 'fork' } }
  let collections = 0
  const requireMock = name => {
    if (name === './src/load-dependabot-alerts.js') return require('./load-dependabot-alerts.js')
    if (name === './src/dependabot-report.js') return require('./dependabot-report.js')
    assert.equal(name, './src/dependabot.js')
    return async args => {
      assert.equal(args.owner, 'sandbox')
      assert.equal(args.repo, 'fork')
      collections++
      return {
        totalAlerts: 3,
        alertCountsBySeverity: { critical: 0, high: 2, moderate: 1, low: 0, unknown: 0 }
      }
    }
  }
  const github = { request: async (route, args) => {
    assert.equal(route, 'GET /repos/{owner}/{repo}/vulnerability-alerts')
    assert.deepEqual(args, { owner: 'sandbox', repo: 'fork' })
    return { status: 204 }
  } }
  await run(github, core, requireMock, process)
  assert.equal(collections, 1)
  assert.match(outputs.body, /Found 3 open Dependabot alerts/)
  assert.match(outputs.body, /sandbox\/fork\/security\/dependabot/)
  delete outputs.body
  github.request = async () => { throw Object.assign(new Error('not found'), { status: 404 }) }
  await run(github, core, requireMock, process)
  assert.match(outputs.body, /results are unavailable/)
  assert.match(outputs.body, /No alert count is available/)
  assert.equal(collections, 1)
  delete outputs.body
  github.request = async () => { throw new Error('installation access denied') }
  await assert.rejects(run(github, core, requireMock, process), /installation access denied/)
  assert.equal(outputs.body, undefined)
  assert.equal(collections, 1)
})
