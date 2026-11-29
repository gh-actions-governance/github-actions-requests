const { createHash } = require('node:crypto')

module.exports = async ({ github, owner, repo, issue_number, stage, body, comparisonBody = body, author }) => {
  if (!author) {
    author = (await github.rest.users.getAuthenticated()).data.login
  }

  const markerPrefix = `<!-- github-actions-requests:${stage}:`
  const digest = createHash('sha256').update(comparisonBody).digest('hex')
  const marker = `${markerPrefix}${digest} -->`
  const comments = await github.paginate(github.rest.issues.listComments, {
    owner, repo, issue_number, per_page: 100
  })
  const previous = comments.reverse().find(comment =>
    comment.user && comment.user.login.toLowerCase() === author.toLowerCase()
      && typeof comment.body === 'string'
      && comment.body.startsWith(markerPrefix)
  )

  if (previous && previous.body.startsWith(`${marker}\n`)) {
    console.log(`Unchanged ${stage} comment already exists; skipping`)
    return
  }

  await github.rest.issues.createComment({
    owner, repo, issue_number, body: `${marker}\n${body}`
  })
}
