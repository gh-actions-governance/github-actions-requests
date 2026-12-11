const assert = require('node:assert/strict')
const test = require('node:test')

const loadDependabotAlerts = require('./load-dependabot-alerts.js')

test('collects alerts only after the API confirms alerts are enabled', async () => {
  const calls = []
  const github = {
    request: async (route, parameters) => {
      calls.push({route, parameters})
      return {status: 204}
    }
  }
  const collectAlerts = async options => {
    calls.push(options)
    return {totalAlerts: 0}
  }

  const result = await loadDependabotAlerts({
    github,
    owner: 'test-owner',
    repo: 'test-repo',
    collectAlerts
  })

  assert.deepEqual(result, {results: {totalAlerts: 0}})
  assert.equal(calls.length, 2)
  assert.equal(calls[0].route, 'GET /repos/{owner}/{repo}/vulnerability-alerts')
  assert.deepEqual(calls[0].parameters, {owner: 'test-owner', repo: 'test-repo'})
})

test('reports a 404 as unavailable without collecting or implying zero', async () => {
  const error = Object.assign(new Error('Not found'), {status: 404})
  const github = {request: async () => { throw error }}
  let collected = false

  const result = await loadDependabotAlerts({
    github,
    owner: 'test-owner',
    repo: 'test-repo',
    collectAlerts: async () => {
      collected = true
    }
  })

  assert.equal(collected, false)
  assert.match(result.unavailableReason, /HTTP 404/)
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'results'), false)
})

test('reports unexpected statuses as unavailable without collecting', async () => {
  const github = {request: async () => ({status: 200})}
  let collected = false

  const result = await loadDependabotAlerts({
    github,
    owner: 'test-owner',
    repo: 'test-repo',
    collectAlerts: async () => {
      collected = true
    }
  })

  assert.equal(collected, false)
  assert.match(result.unavailableReason, /HTTP 200/)
  assert.equal(Object.prototype.hasOwnProperty.call(result, 'results'), false)
})

test('propagates non-404 API errors without collecting', async () => {
  const error = Object.assign(new Error('Forbidden'), {status: 403})
  const github = {request: async () => { throw error }}
  let collected = false

  await assert.rejects(
    loadDependabotAlerts({
      github,
      owner: 'test-owner',
      repo: 'test-repo',
      collectAlerts: async () => {
        collected = true
      }
    }),
    error
  )
  assert.equal(collected, false)
})

test('propagates collector failures after the availability check', async () => {
  const error = new Error('GraphQL request failed')
  const github = {request: async () => ({status: 204})}

  await assert.rejects(
    loadDependabotAlerts({
      github,
      owner: 'test-owner',
      repo: 'test-repo',
      collectAlerts: async () => { throw error }
    }),
    error
  )
})
