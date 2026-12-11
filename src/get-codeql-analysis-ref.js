module.exports = headBranch => {
  if (typeof headBranch !== 'string' || headBranch.length === 0 || headBranch.trim() !== headBranch) {
    throw new TypeError('Workflow run head_branch must be a non-empty branch name')
  }

  return `refs/heads/${headBranch}`
}
