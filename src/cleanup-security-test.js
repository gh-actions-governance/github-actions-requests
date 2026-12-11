async function assertTestRepository({ github, owner, repo, repositoryId }) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$/.test(owner || '')
      || !/^security-test-[1-9]\d*-[1-9]\d*-[1-9]\d*$/.test(repo || '')
      || !Number.isSafeInteger(repositoryId) || repositoryId <= 0) {
    throw new Error('An exact isolated test repository name and numeric identity are required')
  }
  const { data } = await github.rest.repos.get({ owner, repo })
  if (data.id !== repositoryId || data.fork
      || data.full_name.toLowerCase() !== `${owner}/${repo}`.toLowerCase()) {
    throw new Error('The isolated repository identity changed; refusing to alter Actions settings')
  }
}

async function cleanupSecurityTest({ github, owner, repo, repositoryId,
  sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds)) }) {
  await assertTestRepository({ github, owner, repo, repositoryId })
  const failures = []
  try {
    await github.request('PUT /repos/{owner}/{repo}/actions/permissions', { owner, repo, enabled: false })
  } catch (error) {
    failures.push(error)
  }
  let runs = []
  try {
    runs = await github.paginate('GET /repos/{owner}/{repo}/actions/runs', { owner, repo, per_page: 100 })
  } catch (error) {
    failures.push(error)
  }
  for (const run of runs.filter(candidate => candidate.status !== 'completed')) {
    try {
      if (!Number.isSafeInteger(run.id) || run.id <= 0) throw new Error('An active run had no valid identity')
      try {
        await github.request('POST /repos/{owner}/{repo}/actions/runs/{run_id}/cancel', { owner, repo, run_id: run.id })
      } catch (error) {
        if (error.status !== 409) throw error
      }
      let completed = false
      for (let attempt = 0; attempt < 12; attempt++) {
        const { data } = await github.request('GET /repos/{owner}/{repo}/actions/runs/{run_id}', { owner, repo, run_id: run.id })
        if (data.status === 'completed') {
          completed = true
          break
        }
        if (attempt < 11) await sleep(5000)
      }
      if (!completed) throw new Error(`Test run ${run.id} did not stop after cancellation`)
    } catch (error) {
      failures.push(error)
    }
  }
  try {
    const { data } = await github.request('GET /repos/{owner}/{repo}/actions/permissions', { owner, repo })
    if (data.enabled !== false) throw new Error('GitHub did not confirm Actions are disabled')
  } catch (error) {
    failures.push(error)
  }
  if (failures.length) {
    throw new AggregateError(failures, `Actions cleanup could not be verified: ${failures.map(error => error.message).join('; ')}`)
  }
}

module.exports = { cleanupSecurityTest, assertTestRepository }
