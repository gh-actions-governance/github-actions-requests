const assert = require('node:assert/strict')
const test = require('node:test')

const getCodeQLLanguages = require('./get-codeql-languages.js')

test('maps detected CodeQL languages and excludes unsupported languages', () => {
  assert.deepEqual(
    getCodeQLLanguages({ 'C#': 60, JavaScript: 20, Shell: 20, TypeScript: 10, Python: 0 }),
    ['csharp', 'javascript']
  )
})

test('maps both Linguist C variants to one CodeQL language', () => {
  assert.deepEqual(
    getCodeQLLanguages({ C: 25, 'C++': 75 }),
    ['cpp']
  )
})

test('rejects invalid Linguist output', () => {
  assert.throws(() => getCodeQLLanguages(null), /must be an object/)
})
