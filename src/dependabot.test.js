const assert = require('node:assert/strict')
const test = require('node:test')

const getDependabotAlerts = require('./dependabot.js')

const alert = (state, severity) => ({
  state,
  securityVulnerability: {
    advisory: {severity}
  }
})

test('paginates open alerts and counts every alert by severity', async () => {
  const pages = [
    {
      repository: {
        vulnerabilityAlerts: {
          nodes: [
            alert('OPEN', 'CRITICAL'),
            alert('OPEN', 'HIGH'),
            alert('OPEN', 'HIGH'),
            alert('DISMISSED', 'LOW')
          ],
          pageInfo: {hasNextPage: true, endCursor: 'cursor-1'}
        }
      }
    },
    {
      repository: {
        vulnerabilityAlerts: {
          nodes: [
            alert('OPEN', 'MODERATE'),
            alert('OPEN', 'LOW'),
            alert('OPEN', 'UNKNOWN')
          ],
          pageInfo: {hasNextPage: false, endCursor: null}
        }
      }
    }
  ]
  const requests = []
  const github = {
    graphql: async (query, variables) => {
      requests.push({query, variables})
      return pages.shift()
    }
  }

  const result = await getDependabotAlerts({github, owner: 'test-owner', repo: 'test-repo'})

  assert.deepEqual(result, {
    totalAlerts: 6,
    alertCountsBySeverity: {
      critical: 1,
      high: 2,
      moderate: 1,
      low: 1,
      unknown: 1
    },
    high: 2,
    moderate: 1
  })
  assert.equal(requests.length, 2)
  assert.equal(requests[0].variables.after, null)
  assert.equal(requests[1].variables.after, 'cursor-1')
  assert.match(requests[0].query, /states:\s*\[OPEN\]/)
  assert.match(requests[0].query, /pageInfo/)
})

test('returns zero only after a complete empty result', async () => {
  const github = {
    graphql: async () => ({
      repository: {
        vulnerabilityAlerts: {
          nodes: [],
          pageInfo: {hasNextPage: false, endCursor: null}
        }
      }
    })
  }

  const result = await getDependabotAlerts({github, owner: 'test-owner', repo: 'test-repo'})

  assert.deepEqual(result, {
    totalAlerts: 0,
    alertCountsBySeverity: {
      critical: 0,
      high: 0,
      moderate: 0,
      low: 0,
      unknown: 0
    },
    high: 0,
    moderate: 0
  })
})

test('rejects an incomplete API response instead of reporting zero alerts', async () => {
  const github = {graphql: async () => ({repository: null})}

  await assert.rejects(
    getDependabotAlerts({github, owner: 'test-owner', repo: 'test-repo'}),
    /Dependabot alerts were unavailable.*repository was not returned/
  )
})

test('rejects pagination without a usable cursor', async () => {
  const github = {
    graphql: async () => ({
      repository: {
        vulnerabilityAlerts: {
          nodes: [],
          pageInfo: {hasNextPage: true, endCursor: null}
        }
      }
    })
  }

  await assert.rejects(
    getDependabotAlerts({github, owner: 'test-owner', repo: 'test-repo'}),
    /pagination cursor was invalid/
  )
})

test('rejects an open alert with missing severity data', async () => {
  const github = {
    graphql: async () => ({
      repository: {
        vulnerabilityAlerts: {
          nodes: [{
            state: 'OPEN',
            securityVulnerability: {advisory: {}}
          }],
          pageInfo: {hasNextPage: false, endCursor: null}
        }
      }
    })
  }

  await assert.rejects(
    getDependabotAlerts({github, owner: 'test-owner', repo: 'test-repo'}),
    /an open alert had no severity/
  )
})

test('propagates GraphQL failures instead of reporting zero alerts', async () => {
  const error = new Error('GraphQL request failed')
  const github = {graphql: async () => { throw error }}

  await assert.rejects(
    getDependabotAlerts({github, owner: 'test-owner', repo: 'test-repo'}),
    error
  )
})
