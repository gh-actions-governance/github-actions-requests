const assert = require('node:assert/strict')
const test = require('node:test')

const getCodeQLResults = require('./get-codeql-results.js')

test('does not report zero results when no CodeQL analyses exist', async () => {
  const github = {
    rest: {
      codeScanning: {
        listRecentAnalyses: async () => ({ data: [] }),
        listAlertsForRepo: async () => ({ data: [] })
      }
    }
  }

  const result = await getCodeQLResults({ github, owner: 'fork-owner', repo: 'action' })
  assert.equal(result.results_count, null)
  assert.equal(result.error, 'No CodeQL analysis results were found')
})
