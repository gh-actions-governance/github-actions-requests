const assert = require('node:assert/strict')
const test = require('node:test')

const combineResults = require('./combine-results.js')

function createGitHubMock() {
  let comment
  return {
    github: {
      rest: {
        issues: {
          createComment: async (request) => {
            comment = request
          }
        }
      }
    },
    getComment: () => comment
  }
}

test('reports Linguist detections separately from selected and run CodeQL results', async () => {
  const mock = createGitHubMock()
  await combineResults({
    github: mock.github,
    owner: 'request-owner',
    repo: 'request-repo',
    issue_number: 49,
    codeql_run_link: 'https://github.com/fork-owner/action/actions/runs/123',
    codeqlResult: { results_count: 2 },
    detectedLanguages: { JavaScript: 80, Shell: 20 },
    languageDetectionStatus: 'success',
    codeqlLanguages: ['javascript'],
    codeqlScanStatus: 'success',
    codeqlJobStatus: 'success',
    securityScanStatus: 'failure',
    fs: { existsSync: () => false }
  })

  const body = mock.getComment().body
  assert.match(body, /Languages detected by GitHub Linguist\|completed\|JavaScript, Shell/)
  assert.match(body, /CodeQL-supported languages selected\|javascript\|This is the configured set/)
  assert.match(body, /CodeQL workflow run\|success\|\[CodeQL run\]/)
  assert.match(body, /CodeQL results\|2 result\(s\)/)
})

test('reports a failed CodeQL run without implying results were retrieved', async () => {
  const mock = createGitHubMock()
  await combineResults({
    github: mock.github,
    owner: 'request-owner',
    repo: 'request-repo',
    issue_number: 49,
    codeql_run_link: null,
    detectedLanguages: { Shell: 100 },
    languageDetectionStatus: 'success',
    codeqlLanguages: [],
    codeqlScanStatus: 'failure',
    codeqlJobStatus: 'failure',
    codeqlError: 'No CodeQL-supported languages detected',
    securityScanStatus: 'failure',
    fs: { existsSync: () => false }
  })

  const body = mock.getComment().body
  assert.match(body, /Languages detected by GitHub Linguist\|completed\|Shell/)
  assert.match(body, /CodeQL-supported languages selected\|Unavailable \(CodeQL setup failed\)/)
  assert.match(body, /CodeQL workflow run\|failure\|No run link available/)
  assert.match(body, /CodeQL results\|Unavailable; CodeQL results were not retrieved successfully\|Error: No CodeQL-supported languages detected/)
  assert.match(body, /Security scan: unavailable \(job failure\)/)
})

test('distinguishes an unrun CodeQL job from an empty language selection', async () => {
  const mock = createGitHubMock()
  await combineResults({
    github: mock.github,
    owner: 'request-owner',
    repo: 'request-repo',
    issue_number: 49,
    detectedLanguages: { Shell: 100 },
    languageDetectionStatus: 'success',
    codeqlLanguages: [],
    codeqlScanStatus: '',
    codeqlJobStatus: 'skipped',
    securityScanStatus: 'success',
    securityScanResult: 'result.md',
    fs: { existsSync: () => true, readFileSync: () => 'scan output' }
  })

  const body = mock.getComment().body
  assert.match(body, /CodeQL-supported languages selected\|Unavailable \(CodeQL job did not run\)/)
  assert.match(body, /CodeQL workflow run\|not run\|No run link available/)
})
