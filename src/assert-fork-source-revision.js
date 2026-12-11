const COMMIT_SHA_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i

module.exports = async ({github, owner, repo}) => {
  const {data: fork} = await github.rest.repos.get({owner, repo})
  if (!fork.fork || typeof fork.parent?.full_name !== 'string') {
    throw new Error(`Repository [${owner}/${repo}] is not a fork with a known parent.`)
  }

  const [sourceOwner, sourceRepo, ...extra] = fork.parent.full_name.split('/')
  if (!sourceOwner || !sourceRepo || extra.length > 0) {
    throw new Error(`Fork [${owner}/${repo}] has an invalid parent repository identity.`)
  }
  if (typeof fork.parent.default_branch !== 'string' || fork.parent.default_branch.length === 0) {
    throw new Error(`Parent repository [${fork.parent.full_name}] has no default branch.`)
  }
  if (typeof fork.default_branch !== 'string' || fork.default_branch.length === 0) {
    throw new Error(`Fork [${owner}/${repo}] has no default branch.`)
  }

  const [sourceBranch, forkBranch] = await Promise.all([
    github.rest.repos.getBranch({
      owner: sourceOwner,
      repo: sourceRepo,
      branch: fork.parent.default_branch
    }),
    github.rest.repos.getBranch({
      owner,
      repo,
      branch: fork.default_branch
    })
  ])
  const sourceCommit = sourceBranch.data?.commit?.sha
  const forkCommit = forkBranch.data?.commit?.sha

  if (typeof sourceCommit !== 'string' || !COMMIT_SHA_PATTERN.test(sourceCommit)) {
    throw new Error(`Could not read a full source commit SHA for [${fork.parent.full_name}].`)
  }
  if (typeof forkCommit !== 'string' || !COMMIT_SHA_PATTERN.test(forkCommit)) {
    throw new Error(`Could not read a full fork commit SHA for [${owner}/${repo}].`)
  }
  if (sourceCommit.toLowerCase() !== forkCommit.toLowerCase()) {
    throw new Error(
      `Fork [${owner}/${repo}] is not at the current source revision [${sourceCommit}]; found [${forkCommit}].`
    )
  }

  return {
    sourceOwner,
    sourceRepo,
    sourceBranch: fork.parent.default_branch,
    forkBranch: fork.default_branch,
    sourceCommit: sourceCommit.toLowerCase()
  }
}
