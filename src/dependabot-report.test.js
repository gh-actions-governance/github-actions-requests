const assert = require('node:assert/strict')
const test = require('node:test')

const createReport = require('./dependabot-report.js')

const reportOptions = {
  forkOwner: 'test-owner',
  forkRepo: 'test-repo'
}

test('reports every severity as open alert counts and warns for one high alert', () => {
  const body = createReport({
    ...reportOptions,
    results: {
      totalAlerts: 1,
      alertCountsBySeverity: {
        critical: 0,
        high: 1,
        moderate: 0,
        low: 0,
        unknown: 0
      }
    }
  })

  assert.match(body, /result: ⚠️/)
  assert.match(body, /Found 1 open Dependabot alerts/)
  assert.match(body, /High: 1/)
  assert.match(body, /Critical: 0/)
})

test('reports a green result only for a complete zero-alert result', () => {
  const body = createReport({
    ...reportOptions,
    results: {
      totalAlerts: 0,
      alertCountsBySeverity: {
        critical: 0,
        high: 0,
        moderate: 0,
        low: 0,
        unknown: 0
      }
    }
  })

  assert.match(body, /result: ✅/)
  assert.match(body, /Found 0 open Dependabot alerts/)
})

test('reports unavailable results without a zero count', () => {
  const body = createReport({
    ...reportOptions,
    unavailableReason: 'GitHub returned HTTP 404 while checking alert availability.'
  })

  assert.match(body, /check could not complete: ⚠️/)
  assert.match(body, /alert results are unavailable/)
  assert.match(body, /No alert count is available/)
  assert.doesNotMatch(body, /Found 0 open Dependabot alerts/)
})

test('rejects missing or inconsistent results instead of generating a success report', () => {
  assert.throws(
    () => createReport({...reportOptions}),
    /Dependabot alert results were incomplete/
  )

  assert.throws(
    () => createReport({
      ...reportOptions,
      results: {
        totalAlerts: 1,
        alertCountsBySeverity: {
          critical: 0,
          high: 0,
          moderate: 0,
          low: 0,
          unknown: 0
        }
      }
    }),
    /severity counts did not match the total/
  )
})
