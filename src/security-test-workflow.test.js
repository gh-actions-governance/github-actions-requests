const assert = require('node:assert/strict')
const test = require('node:test')
const { readFileSync } = require('node:fs')
const path = require('node:path')

const workflow = readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'security-test.yml'), 'utf8')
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
  assert.doesNotMatch(workflow, /secrets\.GH_TOKEN|secrets\.APP_PRIVATE_KEY|vars\.APP_CLIENT_ID/)
  assert.match(control, /repositories: \$\{\{ needs\.snapshot\.outputs\.repository \}\}/)
  assert.ok(control.indexOf('Reject stale partial reruns') < control.indexOf('name: Create token'))
  assert.match(workflow, /if: always\(\) && needs\.prepare\.result == 'success'/)
  assert.match(workflow, /environment: security-tests-cleanup/)
  assert.match(workflow, /if: always\(\) && needs\.snapshot\.outputs\.repository != ''/)
  assert.match(workflow, /repositoryId: Number\(process\.env\.REPOSITORY_ID\)/)
})

test('all embedded control scripts compile without interpolating issue data into code', () => {
  const credentialWorkflow = readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'security-test-credentials.yml'), 'utf8')
  const canaryWorkflow = readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'security-test-dependabot-canary.yml'), 'utf8')
  const embedded = scripts(workflow + '\n' + credentialWorkflow + '\n' + canaryWorkflow)
  assert.equal(embedded.length, 14)
  for (const script of embedded) {
    assert.doesNotMatch(script, /\$\{\{\s*github\.event/)
    assert.doesNotThrow(() => new AsyncFunction('github', 'core', 'context', 'process', 'require', script))
  }
})

test('independent lockfile scan has no App secrets and cannot run candidate package scripts', () => {
  const dependencyJob = workflow.slice(workflow.indexOf('\n  dependencies:'))
  assert.match(dependencyJob, /environment: security-tests-execution/)
  assert.doesNotMatch(dependencyJob, /secrets\.|github-token:|npm |yarn |pnpm |pip |docker /)
  assert.match(dependencyJob, /persist-credentials: false/)
  assert.match(dependencyJob, /scan-security-test-lockfiles\.js/)
  const canary = readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'security-test-dependabot-canary.yml'), 'utf8')
  assert.match(canary, /workflow_dispatch:/)
  assert.doesNotMatch(canary, /\n  (issues|push|pull_request):|npm install|npm ci/)
  assert.match(canary, /languages: \[\], positiveControl: true/)
  assert.match(canary, /environment: security-tests-cleanup/)
  for (const text of [workflow, canary]) {
    const cleanup = text.slice(text.indexOf('\n  cleanup:'))
    assert.ok(cleanup.indexOf('Reject stale partial reruns before cleanup credentials')
      < cleanup.indexOf('actions/create-github-app-token@'))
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
      prepare: { result: correlation ? 'success' : 'failure', outputs: {
        issue: '42', correlation, source: 'fixture/action', sha: 'a'.repeat(40)
      } },
      inspect: { result: 'failure', outputs: { languages: '{"JavaScript":100,"Rust":12}' } },
      snapshot: { result: 'success', outputs: { snapshot_sha: 'b'.repeat(40), languages: '["javascript-typescript"]' } },
      scan: { result: 'skipped', outputs: {} },
      cleanup: { result: 'skipped', outputs: {} }
    }
    await report({}, { setFailed: error => failures.push(error) },
      { runId: 123, repo: { owner: 'requests', repo: 'actions' } },
      { env: { JOBS: JSON.stringify(jobs), GITHUB_RUN_ATTEMPT: '2', RUN_URL: 'https://example.invalid/run', TEST_OWNER: 'disposable' } },
      name => {
        if (name === 'node:fs') return { writeFileSync(file, content) {
          assert.equal(file, 'security-test-evidence.json')
          const evidence = JSON.parse(content)
          assert.equal(evidence.test_only, true)
          assert.equal(evidence.promotion_authorized, false)
          assert.equal(evidence.source.sha, 'a'.repeat(40))
          assert.equal(evidence.snapshot.sha, 'b'.repeat(40))
          assert.equal(evidence.inspection.detected_languages.Rust, 12)
          assert.deepEqual(evidence.codeql.selected_languages, ['javascript-typescript'])
        } }
        assert.equal(name, './src/post-stage-comment.js')
        return async args => { posted = args }
      })
    assert.match(posted.body, expected)
    assert.match(posted.body, /CodeQL: Unavailable/)
    assert.match(posted.body, /Dependabot: Unavailable/)
    assert.equal(failures.length > 0, failed)
  }
})
