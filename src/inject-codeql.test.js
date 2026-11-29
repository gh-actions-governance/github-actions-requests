const assert = require('node:assert/strict')
const test = require('node:test')

const injectCodeQL = require('./inject-codeql.js')

test('does not delete existing fork workflows without a CodeQL-supported language', async () => {
  let repositoryRead = false
  const github = {
    rest: {
      repos: {
        get: async () => {
          repositoryRead = true
          return { data: { default_branch: 'main' } }
        }
      }
    }
  }

  await assert.rejects(
    () => injectCodeQL({ github, owner: 'fork-owner', repo: 'action', languages: { Shell: 100 } }),
    /did not detect any CodeQL-supported languages/
  )
  assert.equal(repositoryRead, false)
})
