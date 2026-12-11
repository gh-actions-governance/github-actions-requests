const assert = require('node:assert/strict')
const test = require('node:test')
const { readFileSync } = require('node:fs')
const path = require('node:path')

const workflow = readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'security-test.yml'), 'utf8')
const template = readFileSync(path.join(__dirname, 'security-test-codeql.yml'), 'utf8')
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor

function scripts(text) {
  const lines = text.split(/\r?\n/)
  const result = []
  for (let i = 0; i < lines.length; i++) {
    const match = /^(\s*)script: \|$/.exec(lines[i])
    if (!match) continue
    const indent = match[1].length
    let end = i + 1
    while (end < lines.length && (!lines[end].trim() || /^\s*/.exec(lines[end])[0].length > indent)) end++
    result.push(lines.slice(i + 1, end).map(line => line.slice(indent + 2)).join('\n'))
    i = end - 1
  }
  return result
}

test('candidate execution is separate from App/PAT control jobs and inherited workflows', () => {
  const inspection = workflow.slice(workflow.indexOf('\n  inspect:'), workflow.indexOf('\n  snapshot:'))
  assert.match(inspection, /environment: security-tests-execution/)
  assert.doesNotMatch(inspection, /secrets\.|github-token:|issues: write/)
  assert.equal([...inspection.matchAll(/persist-credentials: false/g)].length, 2)
  const control = workflow.slice(workflow.indexOf('\n  snapshot:'), workflow.indexOf('\n  report:'))
  assert.doesNotMatch(control, /download-artifact|path: action|working-directory: action/)
  assert.match(control, /repositories: \$\{\{ needs\.snapshot\.outputs\.repository \}\}/)
  assert.ok(control.indexOf('Reject stale partial reruns') < control.indexOf('name: Create token'))
  assert.match(workflow, /if: always\(\) && needs\.prepare\.result == 'success'/)
  assert.doesNotMatch(template, /secrets\.|APP_PRIVATE_KEY|GH_TOKEN|workflow_call:|push:|pull_request:/)
  assert.match(template, /persist-credentials: false/)
  assert.match(template, /category: codeql-request-/)
})

test('all embedded control scripts compile without interpolating issue data into code', () => {
  const credentialWorkflow = readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'security-test-credentials.yml'), 'utf8')
  const embedded = scripts(workflow + '\n' + credentialWorkflow)
  assert.equal(embedded.length, 7)
  for (const script of embedded) {
    assert.doesNotMatch(script, /\$\{\{\s*github\.event/)
    assert.doesNotThrow(() => new AsyncFunction('github', 'core', 'context', 'process', 'require', script))
  }
})

test('report-only reruns are stale, while disabled first attempts are clearly not started', async () => {
  const report = new AsyncFunction('github', 'core', 'context', 'process', 'require', scripts(workflow).at(-1))
  for (const [correlation, expected, failed] of [
    ['123-1', /BLOCKED \/ STALE/, true],
    [undefined, /NOT STARTED/, false],
    ['123-2', /Fresh attempt/, false]
  ]) {
    let posted
    const failures = []
    const jobs = {
      prepare: { result: correlation ? 'success' : 'failure', outputs: { issue: '42', correlation } },
      inspect: { result: 'failure', outputs: {} },
      snapshot: { result: 'skipped', outputs: {} },
      scan: { result: 'skipped', outputs: {} }
    }
    await report({}, { setFailed: error => failures.push(error) },
      { runId: 123, repo: { owner: 'requests', repo: 'actions' } },
      { env: { JOBS: JSON.stringify(jobs), GITHUB_RUN_ATTEMPT: '2', RUN_URL: 'https://example.invalid/run', TEST_OWNER: 'disposable' } },
      name => {
        assert.equal(name, './src/post-stage-comment.js')
        return async args => { posted = args }
      })
    assert.match(posted.body, expected)
    assert.match(posted.body, /CodeQL: Unavailable/)
    assert.match(posted.body, /Dependabot: Unavailable/)
    assert.equal(failures.length > 0, failed)
  }
})
