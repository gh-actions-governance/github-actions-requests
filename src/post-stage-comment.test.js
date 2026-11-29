const assert = require('node:assert/strict')
const test = require('node:test')
const post = require('./post-stage-comment')

function fixture() {
  const comments = []
  const requests = []
  const issues = {
    listComments: async () => {},
    createComment: async request => {
      requests.push(request)
      comments.push({ user: { login: 'automation' }, body: request.body })
    }
  }
  const github = {
    rest: {
      issues,
      users: { getAuthenticated: async () => ({ data: { login: 'automation' } }) }
    },
    paginate: async (method, options) => {
      assert.equal(method, issues.listComments)
      assert.equal(options.per_page, 100)
      return [...comments]
    }
  }
  const args = { github, owner: 'o', repo: 'r', issue_number: 1, stage: 'results', body: 'result A' }
  return { comments, requests, args }
}

test('skips repeated results but preserves changed results and distinct stages', async () => {
  const { requests, args } = fixture()
  await post(args)
  await post(args)
  await post({ ...args, stage: 'progress' })
  await post({ ...args, body: 'result B' })
  await post(args)
  assert.equal(requests.length, 4)
  assert.match(requests[0].body, /result A$/)
  assert.match(requests[2].body, /result B$/)
})

test('uses all paginated comments, ignores other authors and retains humans', async () => {
  const { comments, requests, args } = fixture()
  await post(args)
  for (let i = 0; i < 101; i++) {
    comments.push({ user: { login: 'human' }, body: requests[0].body })
  }
  await post(args)
  assert.equal(requests.length, 1)
  assert.equal(comments.length, 102)
  comments[0].user.login = 'someone-else'
  await post(args)
  assert.equal(requests.length, 2)
})

test('compares semantic result without discarding the original run link', async () => {
  const { requests, args } = fixture()
  await post({ ...args, body: 'result A\nrun 1', comparisonBody: 'result A' })
  await post({ ...args, body: 'result A\nrun 2', comparisonBody: 'result A' })
  assert.equal(requests.length, 1)
  assert.match(requests[0].body, /run 1$/)
})

test('propagates read and write errors so retries can recheck', async () => {
  const { requests, args } = fixture()
  const paginate = args.github.paginate
  args.github.paginate = async () => { throw new Error('list failed') }
  await assert.rejects(post(args), /list failed/)
  assert.equal(requests.length, 0)
  args.github.paginate = paginate
  const create = args.github.rest.issues.createComment
  args.github.rest.issues.createComment = async request => {
    await create(request)
    throw new Error('response lost')
  }
  await assert.rejects(post(args), /response lost/)
  args.github.rest.issues.createComment = create
  await post(args)
  assert.equal(requests.length, 1)
})

test('does not replace legacy comments and propagates identity failures', async () => {
  const { comments, requests, args } = fixture()
  comments.push({ user: { login: 'automation' }, body: 'result A' })
  args.github.rest.users.getAuthenticated = async () => { throw new Error('identity unavailable') }
  await assert.rejects(post(args), /identity unavailable/)
  await post({ ...args, author: 'automation' })
  assert.equal(comments.length, 2)
  assert.equal(requests.length, 1)
})
