const assertForkSourceRevision = require('./assert-fork-source-revision.js')
const COMMIT_SHA_PATTERN = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i

function wait(milliseconds) {
    return new Promise(_resolve => {
        if (typeof milliseconds !== 'number') {
        throw new Error('milliseconds not a number')
        }
        setTimeout(() => _resolve('done!'), milliseconds)
    })
}

module.exports = async ({github, owner, repo, languages, sleep = wait}) => {

    async function addCodeQLworkflow(github, owner, repo, languageString) {
        
        const { readFileSync } = require('fs')
        const path = 'codeql-analysis.yml'
        let content = readFileSync(`${process.env.GITHUB_WORKSPACE}/${path}`, 'utf8')
        // replace the default language string with the new one
        const language = "language: [ 'cpp', 'csharp', 'go', 'java', 'javascript', 'python' ]"
        content = content.toString('utf8').replace(language, languageString)
        
        const targetPath = ".github/workflows/codeql-analysis.yml"                                    
        console.log(`Uploading the CodeQL workflow to the forked repository`)
        const {data} = await github.rest.repos.createOrUpdateFileContents({
            owner,
            repo,
            path: targetPath,
            message: "🤖 Adding CodeQL workflow file",
            content: Buffer.from(content).toString('base64'),
            sha: undefined
        })

        // wait for the backend to process the new file, so that we don't trigger it to fast
        await sleep(5000)
        console.log('CodeQL workflow uploaded')
        return {targetPath, scanCommit: data.commit.sha}
    }

    async function deleteExistingWorkflows(github, owner, repo, expectedSourceCommit) {
        console.log(`Deleting existing workflows in the fork`) 
        // load default branch from repo
        const {data: repository} = await github.rest.repos.get({
            owner,
            repo
        })

        console.log(`Default_branch for repo [${repo}] is [${repository.default_branch}]`)
        
        // get ref for default branch
        const ref = repository.default_branch
        // https://docs.github.com/en/rest/reference/git#get-a-reference
        const {
          data: {
            object: {sha}
          }
        } = await github.request('GET /repos/{owner}/{repo}/git/ref/{ref}', {
          owner,
          repo,
          ref: `heads/${ref}`
        })

        if (typeof sha !== 'string' || !COMMIT_SHA_PATTERN.test(sha) ||
            sha.toLowerCase() !== expectedSourceCommit) {
          throw new Error(
            `Fork [${owner}/${repo}] changed from source revision [${expectedSourceCommit}] before CodeQL setup; found [${sha}].`
          )
        }

        // delete everything in the .github/workflows folder
        // https://docs.github.com/en/graphql/reference/mutations#createcommitonbranch
        await github.graphql(
          `mutation (
          $nwo: String!,
          $branch: String!,
          $oid: GitObjectID!
        ) {
          createCommitOnBranch(input: {
            branch: { repositoryNameWithOwner: $nwo, branchName: $branch },
            expectedHeadOid: $oid,
            message: { headline: "🤖 Delete existing workflows" },
            fileChanges: {
              deletions: [{ path: ".github/workflows" }]
            }
          }) {
            commit { url,  oid }
          }
        }`,
            {
              nwo: `${owner}/${repo}`,
              branch: ref,
              oid: sha
            }
          )

        return ref
    }

    function loadLanguagesToAnalyse(languages) {
      console.log(`Languages inputs: [${JSON.stringify(languages)}]`)
      const getCodeQLLanguages = require('./get-codeql-languages.js')
      const languagesToAnalyse = getCodeQLLanguages(languages)

      if (languagesToAnalyse.length === 0) {
        throw new Error('Linguist did not detect any CodeQL-supported languages in the requested action')
      }

      // convert to string for the YAML file
      const languageString = `language: [ ${languagesToAnalyse.map(language => `'${language}'`).join(', ')} ]`

      return { languageString, languagesToAnalyse }
    }

    console.log(`Looking at this repository: [${owner}/${repo}]`)
    const { languageString, languagesToAnalyse } = loadLanguagesToAnalyse(languages)
    const sourceRevision = await assertForkSourceRevision({github, owner, repo})
    console.log(`Verified CodeQL source revision [${sourceRevision.sourceCommit}] from [${sourceRevision.sourceOwner}/${sourceRevision.sourceRepo}]`)
    const ref = await deleteExistingWorkflows(github, owner, repo, sourceRevision.sourceCommit)
    const {targetPath, scanCommit} = await addCodeQLworkflow(github, owner, repo, languageString)
    const {data: branch} = await github.rest.repos.getBranch({owner, repo, branch: ref})
    const currentCommit = branch?.commit?.sha
    if (typeof scanCommit !== 'string' || !COMMIT_SHA_PATTERN.test(scanCommit) ||
        typeof currentCommit !== 'string' || !COMMIT_SHA_PATTERN.test(currentCommit) ||
        currentCommit.toLowerCase() !== scanCommit.toLowerCase()) {
      throw new Error(`Fork [${owner}/${repo}] changed while installing the CodeQL workflow; refusing to scan an unverified revision.`)
    }

    return {
        ref,
        targetPath,
        codeqlLanguages: languagesToAnalyse,
        sourceCommit: sourceRevision.sourceCommit,
        scanCommit
    }
}