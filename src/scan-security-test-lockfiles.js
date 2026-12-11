const { execFileSync } = require('node:child_process')
const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, appendFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const path = require('node:path')
const { dependencyFile } = require('./dependency-inventory.js')

function summarizeScan(report, metadata, lockfiles, root) {
  if (report.SchemaVersion !== 2 || !Array.isArray(report.Results)
      || typeof metadata.Version !== 'string' || !metadata.VulnerabilityDB
      || !Number.isFinite(Date.parse(metadata.VulnerabilityDB.UpdatedAt))) {
    throw new Error('Trivy report or scanner/database identity was incomplete')
  }
  const scanned = []
  const findings = []
  for (const result of report.Results) {
    if (typeof result.Target !== 'string' || !Array.isArray(result.Packages)
        || !result.Packages.every(pkg => typeof pkg.Name === 'string' && typeof pkg.Version === 'string')
        || (result.Vulnerabilities != null && !Array.isArray(result.Vulnerabilities))) {
      throw new Error('Trivy returned incomplete package coverage')
    }
    const target = (path.isAbsolute(result.Target) ? path.relative(root, result.Target) : result.Target)
      .replaceAll('\\', '/').replace(/^\.\//, '')
    if (!lockfiles.includes(target)) throw new Error('Trivy reported an unexpected scan target')
    if (result.Packages.length) scanned.push(target)
    for (const finding of result.Vulnerabilities || []) {
      if (typeof finding.VulnerabilityID !== 'string' || typeof finding.PkgName !== 'string'
          || typeof finding.InstalledVersion !== 'string'
          || !['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'].includes(finding.Severity)) {
        throw new Error('Trivy returned an incomplete vulnerability')
      }
      findings.push({ manifest_path: target, id: finding.VulnerabilityID, package: finding.PkgName,
        installed_version: finding.InstalledVersion, fixed_version: finding.FixedVersion || null,
        severity: finding.Severity })
    }
  }
  const missing = lockfiles.filter(file => !scanned.includes(file))
  return {
    status: missing.length ? 'partial' : findings.length ? 'findings-observed' : 'no-findings-observed',
    scanner: { name: 'Trivy', version: metadata.Version, database: metadata.VulnerabilityDB },
    scanned_lockfiles: scanned, unverified_lockfiles: missing, findings
  }
}

function scanLockfiles({ directory, expectedSha,
  run = (binary, args) => execFileSync(binary, args, { encoding: 'utf8', timeout: 240000, maxBuffer: 25_000_000 }),
  record = evidence => writeFileSync('dependency-scan.json', JSON.stringify(evidence, null, 2)) }) {
  const evidence = { test_only: true, promotion_authorized: false, source_sha: expectedSha,
    status: 'unavailable', started_at: new Date().toISOString() }
  const temporary = mkdtempSync(path.join(tmpdir(), 'security-lockfiles-'))
  const target = path.join(temporary, 'input')
  const git = args => run('git', ['--no-replace-objects', '-c', 'core.fsmonitor=false',
    '-c', `core.hooksPath=${path.join(temporary, 'no-hooks')}`, '-C', directory, ...args])
  let failure
  try {
    if (!/^[a-f0-9]{40}$/.test(expectedSha) || git(['rev-parse', 'HEAD']).trim() !== expectedSha) {
      throw new Error('Lockfile scan checkout does not match the requested SHA')
    }
    const entries = git(['ls-tree', '-r', '-z', 'HEAD']).split('\0').filter(Boolean).map(line => {
      const match = /^(\d+) (\w+) ([a-f0-9]{40})\t([\s\S]+)$/.exec(line)
      if (!match) throw new Error('Invalid tracked file inventory')
      return { mode: match[1], type: match[2], sha: match[3], path: match[4] }
    })
    const blobs = new Map()
    const readBlob = entry => {
      if (!blobs.has(entry.sha)) {
        const size = Number(git(['cat-file', '-s', entry.sha]).trim())
        if (!Number.isSafeInteger(size) || size > 2_000_000) throw new Error('Lockfile exceeds the 2 MB scan limit')
        blobs.set(entry.sha, git(['cat-file', 'blob', entry.sha]))
      }
      return blobs.get(entry.sha)
    }
    const files = entries.map(entry => ({ entry, file: dependencyFile(entry.path) })).filter(item => item.file)
    if (files.length > 200) throw new Error('Dependency inventory exceeds 200 tracked manifests/lockfiles')
    evidence.manifests = files.map(({ entry, file }) => ({ ...file, blob_sha: entry.sha,
      regular_file: ['100644', '100755'].includes(entry.mode) }))
    evidence.unmaterialized_submodules = entries.filter(entry => entry.mode === '160000').map(entry => entry.path)
    const lockfiles = files.filter(({ entry, file }) => file.lockfile && ['100644', '100755'].includes(entry.mode))
    evidence.unsupported_manifests = evidence.manifests.filter(file => !file.regular_file
      || (!file.lockfile && !evidence.manifests.some(other => other.lockfile && other.regular_file
        && other.ecosystem === file.ecosystem && path.dirname(other.path) === path.dirname(file.path))))
      .map(file => file.path)
    if (!lockfiles.length) {
      evidence.status = files.length || evidence.unmaterialized_submodules.length ? 'partial' : 'not-applicable'
      evidence.reason = 'No supported regular lockfiles; this is not a clean dependency verdict'
    } else {
      mkdirSync(target)
      let totalBytes = 0
      for (const { entry } of lockfiles) {
        const content = readBlob(entry)
        totalBytes += Buffer.byteLength(content)
        if (totalBytes > 20_000_000) throw new Error('Lockfiles exceed the 20 MB scan limit')
        const destination = path.join(target, ...entry.path.split('/'))
        mkdirSync(path.dirname(destination), { recursive: true })
        writeFileSync(destination, content)
      }
      const config = path.join(temporary, 'trivy.yaml')
      const ignore = path.join(temporary, 'ignore')
      const reportFile = path.join(temporary, 'trivy.json')
      writeFileSync(config, '{}\n')
      writeFileSync(ignore, '')
      run('trivy', ['fs', '--scanners', 'vuln', '--offline-scan', '--list-all-pkgs',
        '--config', config, '--ignorefile', ignore, '--cache-dir', path.join(temporary, 'cache'),
        '--format', 'json', '--output', reportFile, '--exit-code', '0', target])
      const report = JSON.parse(readFileSync(reportFile, 'utf8'))
      evidence.raw_report = report
      const metadata = JSON.parse(run('trivy', ['version', '--format', 'json', '--cache-dir', path.join(temporary, 'cache')]))
      Object.assign(evidence, summarizeScan(report, metadata, lockfiles.map(({ entry }) => entry.path), target))
      if ((evidence.unsupported_manifests.length || evidence.unmaterialized_submodules.length)
          && evidence.status === 'no-findings-observed') evidence.status = 'partial'
    }
    if (git(['rev-parse', 'HEAD']).trim() !== expectedSha) throw new Error('Source revision changed during lockfile scan')
  } catch (error) {
    evidence.status = 'unavailable'
    evidence.reason = error.message
    failure = error
  } finally {
    evidence.finished_at = new Date().toISOString()
    record(evidence)
    rmSync(temporary, { recursive: true, force: true })
  }
  if (failure) throw failure
  return evidence
}

if (require.main === module) {
  try {
    const result = scanLockfiles({ directory: path.resolve(process.argv[2] || 'action'), expectedSha: process.env.SOURCE_SHA })
    if (process.env.GITHUB_OUTPUT) {
      appendFileSync(process.env.GITHUB_OUTPUT, `summary=${JSON.stringify({
        status: result.status, source_sha: result.source_sha, scanner: result.scanner,
        finding_count: result.findings?.length ?? null, unverified_lockfiles: result.unverified_lockfiles,
        unsupported_manifests: result.unsupported_manifests
      })}\n`)
    }
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}

module.exports = { scanLockfiles, summarizeScan }
