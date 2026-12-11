const assert = require('node:assert/strict')
const test = require('node:test')

const combineResults = require('./combine-results.js')

function createGitHubMock() {
  let comment
  const comments = []
  return {
    github: {
      paginate: async () => [...comments],
      rest: {
        users: { getAuthenticated: async () => ({ data: { login: 'automation' } }) },
        issues: {
          createComment: async (request) => {
            comment = request
            comments.push({ user: { login: 'automation' }, body: request.body })
          }
        }
      }
    },
    getComment: () => comment,
    comments
  }
}

test('suppresses unchanged results across runs but reports changed outcomes', async () => {
  const mock = createGitHubMock()
  const args = {
    github: mock.github, owner: 'request-owner', repo: 'request-repo', issue_number: 49,
    workflow_run_link: 'https://example.test/request/1',
    codeql_run_link: 'https://example.test/codeql/1',
    codeqlResult: { results_count: 2 }, codeqlJobStatus: 'success',
    securityScanStatus: 'failure', fs: { existsSync: () => false }
  }
  await combineResults(args)
  await combineResults({ ...args, workflow_run_link: 'https://example.test/request/2', codeql_run_link: 'https://example.test/codeql/2' })
  assert.equal(mock.comments.length, 1)
  await combineResults({ ...args, codeqlResult: { results_count: 3 } })
  assert.equal(mock.comments.length, 2)
})

test('uses the supplied bot identity instead of looking up a user for request comments', async () => {
  const mock = createGitHubMock()
  mock.github.rest.users.getAuthenticated = async () => { throw new Error('user endpoint unavailable') }
  await combineResults({
    github: mock.github, owner: 'request-owner', repo: 'request-repo', issue_number: 1,
    commentAuthor: 'github-actions[bot]', codeqlJobStatus: 'failure',
    securityScanStatus: 'failure', fs: { existsSync: () => false }
  })
  assert.match(mock.getComment().body, /CodeQL results\|Unavailable/)
})

test('reports Linguist detections separately from selected and run CodeQL results', async () => {
  const mock = createGitHubMock()
  await combineResults({
    github: mock.github,
    owner: 'request-owner',
    repo: 'request-repo',
    issue_number: 49,
    workflow_run_link: 'https://github.com/request-owner/request-repo/actions/runs/456',
    codeql_run_link: 'https://github.com/fork-owner/action/actions/runs/123',
    codeqlResult: { results_count: 2 },
    detectedLanguages: { JavaScript: 80, Shell: 20 },
    languageDetectionStatus: 'success',
    codeqlLanguages: ['javascript'],
    codeqlLanguageResults: [{language: 'javascript', status: 'success'}],
    codeqlScanStatus: 'success',
    codeqlJobStatus: 'success',
    securityScanStatus: 'failure',
    fs: { existsSync: () => false }
  })

  const body = mock.getComment().body
  assert.match(body, /Languages detected by GitHub Linguist\|completed\|JavaScript, Shell/)
  assert.match(body, /CodeQL-supported languages selected\|javascript\|This is the configured set/)
  assert.match(body, /CodeQL languages scanned successfully\|javascript\|javascript: success/)
  assert.match(body, /Request workflow run\|available\|\[View workflow run\]\(https:\/\/github.com\/request-owner\/request-repo\/actions\/runs\/456\)/)
  assert.match(body, /CodeQL workflow run\|success\|\[CodeQL run\]/)
  assert.match(body, /CodeQL results\|2 result\(s\)/)
})

test('reports successful languages separately when another CodeQL language fails', async () => {
  const mock = createGitHubMock()
  await combineResults({
    github: mock.github,
    owner: 'request-owner',
    repo: 'request-repo',
    issue_number: 2,
    codeql_run_link: 'https://github.com/fork-owner/action/actions/runs/124',
    detectedLanguages: { JavaScript: 70, Python: 30 },
    languageDetectionStatus: 'success',
    codeqlLanguages: ['javascript', 'python'],
    codeqlLanguageResults: [
      {language: 'javascript', status: 'success'},
      {language: 'python', status: 'failure'}
    ],
    codeqlScanStatus: 'partial',
    codeqlJobStatus: 'success',
    securityScanStatus: 'failure',
    fs: { existsSync: () => false }
  })

  const body = mock.getComment().body
  assert.match(body, /CodeQL-supported languages selected\|javascript, python\|This is the configured set/)
  assert.match(body, /CodeQL languages scanned successfully\|javascript\|javascript: success; python: failure/)
  assert.match(body, /CodeQL workflow run\|partial\|\[CodeQL run\]/)
})

test('reports no successful languages when every CodeQL language scan fails', async () => {
  const mock = createGitHubMock()
  await combineResults({
    github: mock.github,
    owner: 'request-owner',
    repo: 'request-repo',
    issue_number: 2,
    codeql_run_link: 'https://github.com/fork-owner/action/actions/runs/125',
    detectedLanguages: { Python: 100 },
    languageDetectionStatus: 'success',
    codeqlLanguages: ['python'],
    codeqlLanguageResults: [{language: 'python', status: 'failure'}],
    codeqlScanStatus: 'failure',
    codeqlJobStatus: 'failure',
    codeqlError: 'No CodeQL language scans completed successfully',
    securityScanStatus: 'failure',
    fs: { existsSync: () => false }
  })

  const body = mock.getComment().body
  assert.match(body, /CodeQL languages scanned successfully\|None\|python: failure/)
  assert.match(body, /CodeQL workflow run\|failure\|\[CodeQL run\]/)
  assert.match(body, /CodeQL results\|Unavailable; CodeQL results were not retrieved successfully/)
})

test('reports a failed CodeQL run without implying results were retrieved', async () => {
  const mock = createGitHubMock()
  await combineResults({
    github: mock.github,
    owner: 'request-owner',
    repo: 'request-repo',
    issue_number: 49,
    workflow_run_link: 'https://github.com/request-owner/request-repo/actions/runs/789',
    codeql_run_link: null,
    detectedLanguages: { Shell: 100 },
    languageDetectionStatus: 'success',
    codeqlLanguages: [],
    codeqlLanguageResults: [],
    codeqlScanStatus: 'failure',
    codeqlJobStatus: 'failure',
    codeqlError: 'No CodeQL-supported languages detected',
    securityScanStatus: 'failure',
    fs: { existsSync: () => false }
  })

  const body = mock.getComment().body
  assert.match(body, /Languages detected by GitHub Linguist\|completed\|Shell/)
  assert.match(body, /CodeQL-supported languages selected\|Unavailable \(CodeQL setup failed\)/)
  assert.match(body, /Request workflow run\|available\|\[View workflow run\]\(https:\/\/github.com\/request-owner\/request-repo\/actions\/runs\/789\)/)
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
  assert.match(body, /Request workflow run\|unavailable\|No run link available/)
  assert.match(body, /CodeQL workflow run\|not run\|No run link available/)
})
