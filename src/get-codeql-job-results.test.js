const assert = require('node:assert/strict')
const test = require('node:test')

const getCodeQLJobResults = require('./get-codeql-job-results.js')

test('reports the completed outcome for each selected CodeQL language', () => {
  const results = getCodeQLJobResults({
    languages: ['javascript', 'python'],
    workflowConclusion: 'failure',
    jobs: [
      {name: 'Analyze (javascript)', status: 'completed', conclusion: 'success'},
      {name: 'Analyze (python)', status: 'completed', conclusion: 'failure'}
    ]
  })

  assert.deepEqual(results, {
    languageResults: [
      {language: 'javascript', status: 'success'},
      {language: 'python', status: 'failure'}
    ],
    successfulLanguages: ['javascript'],
    scanStatus: 'partial',
    scanResult: 0
  })
})

test('does not claim success when a selected language job is unavailable or incomplete', () => {
  const results = getCodeQLJobResults({
    languages: ['javascript', 'python', 'java'],
    workflowConclusion: 'failure',
    jobs: [
      {name: 'Analyze (javascript)', status: 'in_progress', conclusion: null},
      {name: 'Analyze (python)', status: 'completed', conclusion: 'cancelled'}
    ]
  })

  assert.deepEqual(results, {
    languageResults: [
      {language: 'javascript', status: 'in_progress'},
      {language: 'python', status: 'cancelled'},
      {language: 'java', status: 'not reported'}
    ],
    successfulLanguages: [],
    scanStatus: 'failure',
    scanResult: 1
  })
})

test('requires every selected language and the workflow to succeed for an overall success', () => {
  const results = getCodeQLJobResults({
    languages: ['javascript'],
    workflowConclusion: 'success',
    jobs: [
      {name: 'Analyze (javascript)', status: 'completed', conclusion: 'success'}
    ]
  })

  assert.equal(results.scanStatus, 'success')
  assert.equal(results.scanResult, 0)
})
