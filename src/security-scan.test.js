const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')

const script = path.join(__dirname, 'security-scan.sh')

function runScan({ metadata = 'action.yml', using = 'composite', image = 'docker://example/image:tag',
  workflows = {}, emptyWorkflows = false, dependabot,
  trivyResult = '{"SchemaVersion":2,"ArtifactType":"container_image","ArtifactName":"fixture"}', trivyStatus = 0 } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'security-scan-test-'))
  try {
    const action = path.join(dir, 'action')
    const bin = path.join(dir, 'bin')
    fs.mkdirSync(action)
    fs.mkdirSync(bin)
    if (metadata) fs.writeFileSync(path.join(action, metadata), 'fixture metadata\n')
    if (dependabot || emptyWorkflows || Object.keys(workflows).length) {
      fs.mkdirSync(path.join(action, '.github', 'workflows'), { recursive: true })
      if (dependabot) fs.writeFileSync(path.join(action, '.github', dependabot), 'version: 2\n')
      for (const [name, content] of Object.entries(workflows)) {
        fs.writeFileSync(path.join(action, '.github', 'workflows', name), content)
      }
    }
    const mocks = {
      yq: 'test -f "$3" || exit 1\ncase "$2" in .runs.using) printf "%s\\n" "$MOCK_USING";; .runs.image) printf "%s\\n" "$MOCK_IMAGE";; *) exit 1;; esac',
      sudo: 'case "$1" in apt-key|tee) cat >/dev/null;; esac\nexit 0',
      wget: 'echo mock-key',
      lsb_release: 'echo fixture',
      docker: 'echo "$*" >> docker-calls',
      trivy: 'echo "$*" >> trivy-calls\nprintf "%s\\n" "$MOCK_TRIVY_RESULT"; exit "$MOCK_TRIVY_STATUS"'
    }
    for (const [name, body] of Object.entries(mocks)) {
      fs.writeFileSync(path.join(bin, name), `#!/bin/bash\n${body}\n`, { mode: 0o755 })
    }
    const output = path.join(dir, 'output')
    const result = spawnSync('bash', [script], {
      cwd: dir,
      encoding: 'utf8',
      env: {
        ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}`,
        GITHUB_OUTPUT: output, ACTION: 'fixture/action',
        MOCK_USING: using, MOCK_IMAGE: image, MOCK_TRIVY_RESULT: trivyResult,
        MOCK_TRIVY_STATUS: String(trivyStatus)
      }
    })
    if (result.error) throw result.error
    const outputs = Object.fromEntries((fs.existsSync(output) ? fs.readFileSync(output, 'utf8') : '')
      .trim().split('\n').filter(Boolean).map(line => {
        const index = line.indexOf('=')
        return [line.slice(0, index), line.slice(index + 1)]
      }))
    return { ...result, outputs, dockerCalls: fs.existsSync(path.join(dir, 'docker-calls'))
      ? fs.readFileSync(path.join(dir, 'docker-calls'), 'utf8') : '',
    trivyCalls: fs.existsSync(path.join(dir, 'trivy-calls'))
      ? fs.readFileSync(path.join(dir, 'trivy-calls'), 'utf8') : '' }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test('non-Docker action checks .yaml metadata and static configuration', () => {
  const result = runScan({
    metadata: 'action.yaml', dependabot: 'dependabot.yaml',
    workflows: {
      'codeql.yaml': '  - uses: github/codeql-action/init@v3\n  - uses: github/codeql-action/analyze@v3\n',
      'other.yml': 'name: another workflow\n'
    }
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.outputs.action_uses_docker, 'false')
  assert.equal(result.outputs.has_dependabot_configuration, 'true')
  assert.equal(result.outputs.has_codeql_init, 'true')
  assert.equal(result.outputs.has_codeql_analyze, 'true')
  assert.equal(result.outputs.workflow_with_codeql_init, 'action/.github/workflows/codeql.yaml')
})

test('empty or nonmatching workflows are successful negative checks', () => {
  for (const options of [{ emptyWorkflows: true }, { workflows: { 'other.yaml': 'name: no CodeQL\n' } }]) {
    const result = runScan(options)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.outputs.has_codeql_init, 'false')
    assert.equal(result.outputs.has_codeql_analyze, 'false')
    assert.equal(result.outputs.action_uses_docker, 'false')
  }
})

test('counts structured Trivy vulnerability and secret findings, not text matches', () => {
  const result = runScan({
    using: 'docker',
    trivyResult: JSON.stringify({ SchemaVersion: 2, ArtifactType: 'container_image', ArtifactName: 'fixture', Results: [
      { Vulnerabilities: [{ Severity: 'LOW' }, { Severity: 'CRITICAL' }],
        Secrets: [{ Severity: 'MEDIUM' }, { Severity: 'HIGH' }, { Severity: 'UNKNOWN' }],
        Title: 'HIGH HIGH CRITICAL' }
    ] })
  })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.outputs.low_medium_issues, '2')
  assert.equal(result.outputs.high_critical_issues, '2')
  assert.equal(result.outputs.has_low_medium_issues, 'true')
  assert.equal(result.outputs.has_high_critical_issues, 'true')
  assert.equal(result.dockerCalls, '')
  assert.equal(result.trivyCalls, '--quiet image --format json example/image:tag\n')
})

test('successful empty Trivy results are zero findings', () => {
  const result = runScan({ using: 'docker', image: 'Dockerfile',
    trivyResult: '{"SchemaVersion":2,"ArtifactType":"container_image","ArtifactName":"fixture","Results":[]}' })
  assert.equal(result.status, 0, result.stderr)
  assert.equal(result.outputs.has_low_medium_issues, 'false')
  assert.equal(result.outputs.has_high_critical_issues, 'false')
  assert.match(result.dockerCalls, /build -t action-checkout\/fixture\/action action\//)
  assert.match(result.dockerCalls, /image rm action-checkout\/fixture\/action/)
})

test('failed or invalid scans do not report zero findings', () => {
  for (const options of [
    { trivyStatus: 1 }, { trivyResult: '' }, { trivyResult: '{}' },
    { trivyResult: '{"SchemaVersion":2,"ArtifactType":"container_image","ArtifactName":"fixture","Results":[{"Vulnerabilities":[{}]}]}' },
    { trivyResult: '{"SchemaVersion":2,"ArtifactType":"container_image","ArtifactName":"fixture","Results":[{"Secrets":[{"Severity":"unexpected"}]}]}' }
  ]) {
    const result = runScan({ ...options, using: 'docker' })
    assert.notEqual(result.status, 0)
    assert.equal(result.outputs.has_low_medium_issues, undefined)
    assert.equal(result.outputs.has_high_critical_issues, undefined)
    assert.equal(result.outputs.has_github_folder, 'false')
  }
})

test('missing metadata and unsupported image references fail explicitly', () => {
  for (const options of [
    { metadata: null }, { using: 'null' }, { using: 'unknown' }, { using: 'docker', image: 'null' },
    { using: 'docker', image: './other/Dockerfile' }
  ]) {
    const result = runScan(options)
    assert.notEqual(result.status, 0)
    assert.equal(result.outputs.has_low_medium_issues, undefined)
    assert.notEqual(result.stderr.trim(), '')
  }
})

test('missing Trivy outputs are rendered as unavailable, not zero findings', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'security-comment-test-'))
  try {
    const result = spawnSync('bash', [path.join(__dirname, 'update-issue-comment.sh')], {
      cwd: dir, encoding: 'utf8',
      env: {
        ...process.env, HAS_GITHUB_FOLDER: 'false', HAS_WORKFLOWS_FOLDER: 'false',
        HAS_DEPENDABOT_CONFIGURATION: 'false', HAS_CODEQL_INIT: 'false', HAS_CODEQL_ANALYZE: 'false',
        ACTION_USES_DOCKER: 'true', HAS_LOW_MEDIUM_ISSUES: '', HAS_HIGH_CRITICAL_ISSUES: ''
      }
    })
    assert.equal(result.status, 0, result.stderr)
    const body = fs.readFileSync(path.join(dir, 'result.md'), 'utf8')
    assert.match(body, /LOW or MEDIUM Trivy findings unavailable/)
    assert.match(body, /HIGH or CRITICAL Trivy findings unavailable/)
    assert.doesNotMatch(body, /No (LOW|HIGH)/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
