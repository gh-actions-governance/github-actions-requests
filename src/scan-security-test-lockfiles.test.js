const assert = require('node:assert/strict')
const test = require('node:test')
const { writeFileSync, readFileSync, readdirSync, existsSync } = require('node:fs')
const path = require('node:path')
const { scanLockfiles, summarizeScan } = require('./scan-security-test-lockfiles.js')
const SHA = 'a'.repeat(40)
const metadata = { Version: '0.77.0', VulnerabilityDB: { Version: 2, UpdatedAt: '2026-12-01T00:00:00Z' } }
const result = { Target: 'package-lock.json', Packages: [{ Name: 'lodash', Version: '4.17.20' }],
  Vulnerabilities: [{ VulnerabilityID: 'CVE-2021-23337', PkgName: 'lodash', InstalledVersion: '4.17.20', Severity: 'HIGH' }] }

test('independent scan binds source SHA and scans only copied tracked lockfile data', () => {
  let recorded
  let scannedDirectory
  let executables = []
  const evidence = scanLockfiles({
    directory: __dirname, expectedSha: SHA, record: value => { recorded = value },
    run(binary, args) {
      executables.push(binary)
      if (binary === 'git') {
        if (args.includes('rev-parse')) return SHA
        if (args.includes('ls-tree')) return [
          `100644 blob ${'1'.repeat(40)}\tpackage-lock.json`,
          `100644 blob ${'2'.repeat(40)}\tpackage.json`,
          `100644 blob ${'3'.repeat(40)}\t.trivyignore`,
          `120000 blob ${'4'.repeat(40)}\tsymlink/package-lock.json`
        ].join('\0') + '\0'
        if (args.includes('-s')) return '30'
        assert.ok(!args.includes('4'.repeat(40)), 'must not read dependency symlinks')
        return '{"lockfileVersion":3,"packages":{}}'
      }
      assert.equal(binary, 'trivy')
      if (args[0] === 'version') return JSON.stringify(metadata)
      assert.ok(args.includes('--offline-scan'))
      assert.ok(args.includes('--list-all-pkgs'))
      scannedDirectory = args.at(-1)
      assert.deepEqual(readdirSync(scannedDirectory), ['package-lock.json'])
      assert.equal(readFileSync(args[args.indexOf('--ignorefile') + 1], 'utf8'), '')
      assert.equal(readFileSync(args[args.indexOf('--config') + 1], 'utf8'), '{}\n')
      writeFileSync(args[args.indexOf('--output') + 1], JSON.stringify({ SchemaVersion: 2, Results: [result] }))
      return ''
    }
  })
  assert.equal(recorded, evidence)
  assert.equal(evidence.source_sha, SHA)
  assert.equal(evidence.status, 'findings-observed')
  assert.equal(evidence.findings[0].severity, 'HIGH')
  assert.deepEqual(evidence.unsupported_manifests, ['symlink/package-lock.json'])
  assert.deepEqual([...new Set(executables)], ['git', 'trivy'])
  assert.equal(existsSync(scannedDirectory), false)
})

test('empty/missing package coverage, unsupported targets and invalid reports cannot be clean', () => {
  const report = { SchemaVersion: 2, Results: [] }
  const partial = summarizeScan(report, metadata, ['package-lock.json'], __dirname)
  assert.equal(partial.status, 'partial')
  assert.deepEqual(partial.unverified_lockfiles, ['package-lock.json'])
  for (const [candidate, identity] of [
    [{ SchemaVersion: 2 }, metadata],
    [report, {}],
    [{ SchemaVersion: 2, Results: [{ ...result, Packages: undefined }] }, metadata],
    [{ SchemaVersion: 2, Results: [{ ...result, Target: '../outside' }] }, metadata],
    [{ SchemaVersion: 2, Results: [{ ...result, Vulnerabilities: [{ ...result.Vulnerabilities[0], Severity: null }] }] }, metadata]
  ]) {
    assert.throws(() => summarizeScan(candidate, identity, ['package-lock.json'], path.resolve('.')), /incomplete|unexpected/)
  }
})

test('scanner errors and checkout drift persist unavailable evidence, never zero findings', () => {
  for (const changed of [false, true]) {
    let evidence
    assert.throws(() => scanLockfiles({
      directory: __dirname, expectedSha: SHA, record: value => { evidence = value },
      run(binary, args) {
        if (args.includes('rev-parse')) return changed ? 'b'.repeat(40) : SHA
        if (args.includes('ls-tree')) return `100644 blob ${'1'.repeat(40)}\tpackage-lock.json\0`
        if (args.includes('-s')) return '2'
        if (args.includes('blob')) return '{}'
        throw new Error('scanner unavailable')
      }
    }), /checkout does not match|scanner unavailable/)
    assert.equal(evidence.status, 'unavailable')
    assert.equal(evidence.findings, undefined)
  }
})
