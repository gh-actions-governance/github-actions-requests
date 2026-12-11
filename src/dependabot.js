const ALERTS_QUERY = `
  query ($name: String!, $owner: String!, $after: String) {
    repository(name: $name, owner: $owner) {
      vulnerabilityAlerts(first: 100, after: $after, states: [OPEN]) {
        nodes {
          state
          securityVulnerability {
            advisory {
              severity
            }
          }
        }
        pageInfo {
          endCursor
          hasNextPage
        }
      }
    }
  }
`

const SEVERITIES = ['critical', 'high', 'moderate', 'low', 'unknown']

module.exports = async ({github, owner, repo}) => {
    console.log(`Looking at this repository: [${owner}/${repo}]`)

    const alertCountsBySeverity = Object.fromEntries(SEVERITIES.map(severity => [severity, 0]))
    const seenCursors = new Set()
    let after = null
    let hasNextPage

    do {
        const response = await github.graphql(ALERTS_QUERY, {owner, name: repo, after})
        const repository = response && response.repository
        if (!repository) {
            throw new Error(`Dependabot alerts were unavailable for ${owner}/${repo}: repository was not returned`)
        }

        const connection = repository.vulnerabilityAlerts
        if (!connection || !Array.isArray(connection.nodes) || !connection.pageInfo) {
            throw new Error(`Dependabot alerts were unavailable for ${owner}/${repo}: response was incomplete`)
        }

        for (const alert of connection.nodes) {
            if (!alert || typeof alert.state !== 'string') {
                throw new Error(`Dependabot alerts were unavailable for ${owner}/${repo}: an alert had no state`)
            }
            if (alert.state !== 'OPEN') {
                continue
            }

            const vulnerability = alert.securityVulnerability
            if (!vulnerability || !vulnerability.advisory) {
                throw new Error(`Dependabot alerts were unavailable for ${owner}/${repo}: an open alert had no advisory`)
            }

            const advisory = vulnerability.advisory
            if (!Object.prototype.hasOwnProperty.call(advisory, 'severity')) {
                throw new Error(`Dependabot alerts were unavailable for ${owner}/${repo}: an open alert had no severity`)
            }

            const severity = advisory.severity
            const normalizedSeverity = typeof severity === 'string' ? severity.toLowerCase() : 'unknown'
            const countKey = SEVERITIES.includes(normalizedSeverity) ? normalizedSeverity : 'unknown'
            alertCountsBySeverity[countKey] += 1
        }

        hasNextPage = connection.pageInfo.hasNextPage
        if (typeof hasNextPage !== 'boolean') {
            throw new Error(`Dependabot alerts were unavailable for ${owner}/${repo}: pagination state was missing`)
        }

        if (hasNextPage) {
            const endCursor = connection.pageInfo.endCursor
            if (typeof endCursor !== 'string' || endCursor.length === 0 || seenCursors.has(endCursor)) {
                throw new Error(`Dependabot alerts were unavailable for ${owner}/${repo}: pagination cursor was invalid`)
            }
            seenCursors.add(endCursor)
            after = endCursor
        }
    } while (hasNextPage)

    const totalAlerts = Object.values(alertCountsBySeverity).reduce((total, count) => total + count, 0)
    console.log(`Found ${totalAlerts} open vulnerability alerts`)
    for (const severity of SEVERITIES) {
        console.log(`Found ${alertCountsBySeverity[severity]} open alerts with severity '${severity.toUpperCase()}'`)
    }

    // Keep the existing workflow inputs available until it consumes alertCountsBySeverity.
    return {
        totalAlerts,
        alertCountsBySeverity,
        high: alertCountsBySeverity.high,
        moderate: alertCountsBySeverity.moderate
    }
}
