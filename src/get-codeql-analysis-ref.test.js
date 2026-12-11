const assert = require('node:assert/strict')
const test = require('node:test')

const getCodeQLAnalysisRef = require('./get-codeql-analysis-ref.js')

test('derives the code scanning ref from the workflow run head branch', () => {
  assert.equal(getCodeQLAnalysisRef('main'), 'refs/heads/main')
  assert.equal(getCodeQLAnalysisRef('feature/scan-fix'), 'refs/heads/feature/scan-fix')
})

test('rejects missing or malformed workflow run branch values', () => {
  assert.throws(() => getCodeQLAnalysisRef(null), /head_branch must be a non-empty branch name/)
  assert.throws(() => getCodeQLAnalysisRef(''), /head_branch must be a non-empty branch name/)
  assert.throws(() => getCodeQLAnalysisRef(' main'), /head_branch must be a non-empty branch name/)
})
