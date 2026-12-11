module.exports = async ({github, owner, repo, collectAlerts}) => {
  let response
  try {
    response = await github.request('GET /repos/{owner}/{repo}/vulnerability-alerts', {
      owner,
      repo
    })
  } catch (error) {
    if (!error || error.status !== 404) {
      throw error
    }

    return {
      unavailableReason: 'GitHub returned HTTP 404 while checking whether Dependabot alerts are available.'
    }
  }

  if (!response || response.status !== 204) {
    const status = response && response.status
    return {
      unavailableReason: `GitHub did not confirm that Dependabot alerts are available${status ? ` (HTTP ${status})` : ''}.`
    }
  }

  return {results: await collectAlerts({github, owner, repo})}
}
