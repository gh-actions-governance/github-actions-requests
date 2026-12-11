module.exports = async ({github, owner, repo, issue_number, core}) => {

  console.log(`Looking at this repository: [${owner}/${repo}]`)
  console.log(`Running with issue number [${issue_number}]`)

  // we always need these in the next steps:
  core.setOutput('request_owner', owner)
  core.setOutput('request_repo', repo)
  core.setOutput('request_issue', issue_number)

  if (issue_number == null || issue_number == undefined || issue_number == '') {
    core.setFailed('Issue_number not found')
    return
  }

  const issue = await github.rest.issues.get({
    owner: owner,
    repo: repo,
    issue_number: issue_number,
  })

  if (require('./security-test-request.js').isSecurityTest(issue.data)) {
    throw new Error('Security test issues cannot use the normal scan, Dependabot, or final-signoff fork paths. Use /test-action in the test issue.')
  }
  
  console.log(`Issue body: [${JSON.stringify(issue.data.body)}]`)

  let split
  if (issue.data.body.indexOf('\r\n') > -1) {
    split = issue.data.body.split(/\r\n/) // normal issue
  }
  else {
    split = issue.data.body.split(/\n\n/) // issue from template
  }

  let action
  console.log(`After splitting the body we have [${split.length}] lines`)
  for (let i = 0; i < split.length; i++) {
    console.log(`Line [${i}] [${split[i]}]`)
    if (split[i].startsWith('uses: ')) {
      console.log(`Found uses statement!`)
        
      action = split[i].substring(6)
      let spaceIndex = action.indexOf(' ')
      if (spaceIndex > 0) {
        console.log(`Found space at char [${spaceIndex}], cutting of the action text before it`)
        action = action.substring(0, spaceIndex)        
      }
      console.log(`Found action with name [${action}]`)
      break
    }
  }

  let result
  if (action === null || action === undefined || action === '') {
    console.log('Action to use not found')
    core.setFailed('Action to use not found')
    result = 1
  }
  else {
    console.log('Action to use found')
    result = 0
  }

  // return action
  if (result === 0) {
    const actionMatch = action.match(/^([^/]+)\/([^/@]+)(.*)$/)
    if (!actionMatch) {
      throw new Error(`Could not parse action repository from [${action}]`)
    }

    const [, requestedOwner, requestedName, actionSuffix] = actionMatch
    let repository
    try {
      ({ data: repository } = await github.rest.repos.get({
        owner: requestedOwner,
        repo: requestedName,
      }))
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`Could not resolve action repository [${requestedOwner}/${requestedName}]: ${reason}`)
    }

    const canonicalRepository = repository?.full_name
    if (typeof canonicalRepository !== 'string' || !/^[^/]+\/[^/]+$/.test(canonicalRepository)) {
      throw new Error(`Repository lookup did not return a canonical full name for [${requestedOwner}/${requestedName}]`)
    }

    const [actionOwner, actionName] = canonicalRepository.split('/')
    action = `${canonicalRepository}${actionSuffix}`

    console.log(`Found owner:${actionOwner}`)
    console.log(`Found action:${actionName}`)

    core.setOutput('action', action)
    core.setOutput('owner', actionOwner)
    core.setOutput('name', actionName)
    core.setOutput('fork_name', `${actionOwner}__${actionName}`)
  }

  return { result, action }
}