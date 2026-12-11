const { githubInventory, graphCoverage } = require('./dependency-inventory.js')

const CANARY_ADVISORY = 'GHSA-35jh-r3h4-6jhm'
const CANARY_MANIFEST = 'package-lock.json'
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))

async function downloadSbom(url) {
  const parsed = new URL(url)
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('Invalid SBOM download URL')
  // The signed URL is supplied by GitHub; never forward the App token to it.
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30000) })
  if (!response.ok) throw new Error(`SBOM download failed: HTTP ${response.status}`)
  let size = 0
  const chunks = []
  for await (const chunk of response.body) {
    size += chunk.length
    if (size > 10_000_000) throw new Error('SBOM exceeds the 10 MB evidence limit')
    chunks.push(chunk)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

function alertEvidence(alert) {
  if (!Number.isSafeInteger(alert?.number) || !['open', 'dismissed', 'auto_dismissed', 'fixed'].includes(alert.state)
      || typeof alert.dependency?.package?.name !== 'string'
      || typeof alert.dependency?.package?.ecosystem !== 'string'
      || typeof alert.dependency?.manifest_path !== 'string'
      || typeof alert.security_advisory?.ghsa_id !== 'string'
      || !['low', 'medium', 'high', 'critical'].includes(alert.security_advisory.severity)) {
    throw new Error('Dependabot returned incomplete alert evidence')
  }
  return {
    number: alert.number, state: alert.state, package: alert.dependency.package,
    manifest_path: alert.dependency.manifest_path,
    version_requirement: alert.dependency.version_requirement || null,
    ghsa_id: alert.security_advisory.ghsa_id, cve_id: alert.security_advisory.cve_id || null,
    severity: alert.security_advisory.severity,
    vulnerable_version_range: alert.security_vulnerability?.vulnerable_version_range || null,
    fixed_version: alert.security_vulnerability?.first_patched_version?.identifier || null,
    created_at: alert.created_at || null, updated_at: alert.updated_at || null,
    dismissed_at: alert.dismissed_at || null, dismissed_reason: alert.dismissed_reason || null
  }
}

function retryDelay(error, attempt, now) {
  const headers = error.response?.headers || {}
  const rateLimited = error.status === 429 || (error.status === 403
    && (headers['retry-after'] || headers['x-ratelimit-remaining'] === '0'))
  if (!rateLimited && !(error.status >= 500 && error.status <= 599)) return null
  const retryAfter = Number(headers['retry-after'])
  const reset = Number(headers['x-ratelimit-reset'])
  return Math.max(Math.min(5000 * 2 ** (attempt - 1), 60000),
    Number.isFinite(retryAfter) ? retryAfter * 1000 : 0,
    headers['x-ratelimit-remaining'] === '0' && Number.isFinite(reset) ? reset * 1000 - now() : 0)
}

async function observeDependabot({ github, owner, repo, expectedSha, positiveControl = false,
  sleep = pause, now = Date.now, maxAttempts = 8, deadlineMs = 300000,
  loadInventory = githubInventory, download = downloadSbom }) {
  const started = now()
  const evidence = {
    readiness: 'unverified', status: 'unavailable', snapshot_sha: expectedSha,
    started_at: new Date(started).toISOString(), attempts: 0,
    coverage: { status: 'unavailable' }, alerts: null, counts: null,
    positive_control: positiveControl ? { status: 'not-observed', expected_advisory: CANARY_ADVISORY } : null,
    errors: []
  }
  const args = { owner, repo, request: { timeout: 15000 } }
  let reportId
  let lastReadSucceeded = false
  async function checkSha() {
    const { data } = await github.rest.repos.getBranch({ ...args, branch: 'main' })
    if (data.commit?.sha !== expectedSha) throw new Error('Snapshot changed during Dependabot observation')
  }
  try {
    await checkSha()
    const enabled = await github.request('GET /repos/{owner}/{repo}/vulnerability-alerts', args)
    if (enabled.status !== 204) throw new Error('Dependabot alerts were not confirmed enabled')
    evidence.inventory = await loadInventory({ github, owner, repo, expectedSha, deadline: started + deadlineMs, now })
    for (let attempt = 1; attempt <= maxAttempts && now() - started < deadlineMs; attempt++) {
      evidence.attempts = attempt
      let delay = Math.min(5000 * 2 ** (attempt - 1), 60000)
      lastReadSucceeded = false
      try {
        await checkSha()
        let alertCount = 0
        const alerts = await github.paginate('GET /repos/{owner}/{repo}/dependabot/alerts', {
          ...args, state: 'open,dismissed,auto_dismissed,fixed', per_page: 100
        }, response => {
          if (!Array.isArray(response.data)) throw new Error('Incomplete Dependabot alert page')
          alertCount += response.data.length
          if (alertCount > 10000 || now() - started >= deadlineMs) throw new Error('Dependabot alert collection limit exceeded')
          return response.data
        })
        if (!Array.isArray(alerts)) throw new Error('Dependabot alert collection was incomplete')
        evidence.alerts = alerts.map(alertEvidence)
        evidence.counts = Object.fromEntries(['open', 'dismissed', 'auto_dismissed', 'fixed']
          .map(state => [state, evidence.alerts.filter(alert => alert.state === state).length]))
        evidence.open_by_severity = Object.fromEntries(['critical', 'high', 'medium', 'low']
          .map(severity => [severity, evidence.alerts.filter(alert => alert.state === 'open' && alert.severity === severity).length]))
        lastReadSucceeded = true
        evidence.observed_at = new Date(now()).toISOString()
        if (positiveControl && evidence.alerts.some(alert => alert.ghsa_id === CANARY_ADVISORY
            && alert.package.ecosystem === 'npm' && alert.package.name === 'lodash'
            && alert.manifest_path === CANARY_MANIFEST && alert.state === 'open')) {
          evidence.positive_control.status = 'observed'
        }
        if (!reportId) {
          const generated = await github.request('GET /repos/{owner}/{repo}/dependency-graph/sbom/generate-report', {
            ...args, headers: { 'X-GitHub-Api-Version': '2026-03-10' }
          })
          const prefix = `https://api.github.com/repos/${owner}/${repo}/dependency-graph/sbom/fetch-report/`
          const url = generated.data?.sbom_url
          if (generated.status !== 201 || typeof url !== 'string' || !url.startsWith(prefix)
              || !/^[a-zA-Z0-9-]+$/.test(url.slice(prefix.length))) throw new Error('Invalid asynchronous SBOM report identity')
          reportId = url.slice(prefix.length)
        }
        const response = await github.request('GET /repos/{owner}/{repo}/dependency-graph/sbom/fetch-report/{sbom_uuid}', {
          ...args, sbom_uuid: reportId, request: { timeout: 15000, redirect: 'manual' },
          headers: { 'X-GitHub-Api-Version': '2026-03-10' }
        })
        if (response.status === 302) {
          const document = await download(response.headers.location)
          evidence.coverage = graphCoverage(evidence.inventory, document)
          evidence.coverage.report_id = reportId
          reportId = null
        } else if (response.status !== 202) {
          throw new Error(`Unexpected SBOM response: HTTP ${response.status}`)
        }
        if (evidence.status === 'unavailable' && !evidence.reason) {
          evidence.observation_limit_reached = true
          evidence.reason = 'Observation deadline reached before collection completed'
        }
        await checkSha()
        if (evidence.counts.open > 0 && (!positiveControl || evidence.positive_control.status === 'observed')
            && evidence.coverage.status === 'corroborated') {
          evidence.status = 'findings-observed'
          break
        }
      } catch (error) {
        evidence.errors.push({ attempt, message: error.message, status: error.status || null })
        const retry = retryDelay(error, attempt, now)
        if (retry === null) {
          evidence.status = 'unavailable'
          evidence.reason = error.message
          break
        }
        delay = retry
      }
      const remaining = deadlineMs - (now() - started)
      if (attempt === maxAttempts || delay >= remaining) {
        evidence.status = lastReadSucceeded
          ? evidence.counts.open > 0 ? 'findings-observed' : 'no-findings-observed'
          : 'unavailable'
        evidence.observation_limit_reached = true
        break
      }
      await sleep(delay)
    }
    await checkSha()
  } catch (error) {
    evidence.status = 'unavailable'
    evidence.reason = error.message
    evidence.errors.push({ message: error.message, status: error.status || null })
  }
  evidence.finished_at = new Date(now()).toISOString()
  return evidence
}

function summarizeDependabot(evidence) {
  return {
    readiness: evidence.readiness, status: evidence.status, snapshot_sha: evidence.snapshot_sha,
    counts: evidence.counts, open_by_severity: evidence.open_by_severity, attempts: evidence.attempts,
    reason: evidence.reason || null, observation_limit_reached: Boolean(evidence.observation_limit_reached),
    coverage: { status: evidence.coverage.status,
      missing_package_count: evidence.coverage.missing_packages?.length ?? null,
      unverified_path_count: evidence.coverage.unverified_paths?.length ?? null },
    positive_control: evidence.positive_control,
    details: 'See the attempt-specific dependabot-evidence artifact; never a clean scan verdict'
  }
}

module.exports = { observeDependabot, summarizeDependabot, CANARY_ADVISORY }
