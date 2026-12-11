const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')
const test = require('node:test')

const resolveIssueNumber = require('./resolve-issue-number')
const workflow = readFileSync(
  path.join(__dirname, '../.github/workflows/issue-labeled-as-security-scan.yml'),
  'utf8'
)

test('prefers a valid workflow dispatch issue number', () => {
  assert.equal(resolveIssueNumber({
    dispatchIssueNumber: '42',
    eventIssueNumber: '17'
  }), 42)
})

test('uses the triggering issue number when there is no dispatch input', () => {
  assert.equal(resolveIssueNumber({
    dispatchIssueNumber: '',
    eventIssueNumber: 17
  }), 17)
  assert.equal(resolveIssueNumber({
    dispatchIssueNumber: null,
    eventIssueNumber: '17'
  }), 17)
})

test('rejects malformed, injected, and unsafe issue numbers', () => {
  for (const value of [
    '0',
    '-1',
    '1.5',
    '1e2',
    ' 17',
    '17\nINJECTED_OUTPUT=value',
    '17; process.exit(1)',
    '9007199254740992'
  ]) {
    assert.throws(
      () => resolveIssueNumber({ dispatchIssueNumber: value, eventIssueNumber: '17' }),
      /Issue number must be/
    )
  }

  assert.throws(
    () => resolveIssueNumber({ dispatchIssueNumber: '', eventIssueNumber: '' }),
    /Issue number must be a positive integer/
  )
})

test('keeps event data out of inline shell and JavaScript source', () => {
  assert.match(workflow, /DISPATCH_ISSUE_NUMBER:\s*\$\{\{\s*github\.event\.inputs\.issue\s*\}\}/)
  assert.match(workflow, /EVENT_ISSUE_NUMBER:\s*\$\{\{\s*github\.event\.issue\.number\s*\}\}/)
  assert.match(workflow, /dispatchIssueNumber:\s*process\.env\.DISPATCH_ISSUE_NUMBER/)
  assert.doesNotMatch(workflow, /\$\{\{\s*github\.event\.issue\.title\s*\}\}/)
  assert.doesNotMatch(workflow, /issue_number\s*=\s*\$\{\{\s*github\.event\.inputs\.issue\s*\}\}/)
  assert.doesNotMatch(workflow, /\$\{\{\s*steps\.dispatch_issue_find\.outputs\.issue_number\s*\}\}/)
})
