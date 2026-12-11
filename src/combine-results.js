module.exports = async ({
    github,
    owner,
    repo,
    issue_number,
    workflow_run_link,
    codeql_run_link,
    codeqlResult,
    detectedLanguages = {},
    languageDetectionStatus,
    codeqlLanguages = [],
    codeqlLanguageResults = [],
    codeqlScanStatus,
    codeqlJobStatus,
    codeqlError,
    securityScanStatus,
    securityScanResult,
    fs,
    commentAuthor
}) => {

    console.log(``)
    console.log(`Looking at this repository: [${owner}/${repo}] with issue number [${issue_number}]`)
    const languageNames = Object.keys(detectedLanguages).sort()
    const detectedLanguageText = languageDetectionStatus === 'success'
        ? (languageNames.length > 0 ? languageNames.join(', ') : 'None detected')
        : `Unavailable (Linguist job ${languageDetectionStatus || 'did not complete'})`
    const selectedLanguagesText = codeqlLanguages.length > 0
        ? codeqlLanguages.join(', ')
        : codeqlError
            ? 'Unavailable (CodeQL setup failed)'
            : codeqlJobStatus === 'skipped'
                ? 'Unavailable (CodeQL job did not run)'
                : 'None selected'
    const successfulCodeQLLanguages = codeqlLanguageResults
        .filter(result => result.status === 'success')
        .map(result => result.language)
    const successfulLanguagesText = codeqlLanguageResults.length > 0
        ? (successfulCodeQLLanguages.length > 0 ? successfulCodeQLLanguages.join(', ') : 'None')
        : codeqlLanguages.length > 0
            ? 'Unavailable (per-language outcomes were not retrieved)'
            : 'None selected'
    const languageResultsText = codeqlLanguageResults.length > 0
        ? codeqlLanguageResults.map(result => `${result.language}: ${result.status}`).join('; ')
        : 'No per-language job outcomes available'
    const runStatus = codeqlScanStatus || (codeqlJobStatus === 'skipped' ? 'not run' : 'unknown')
    const hasCodeQLResults = codeqlJobStatus === 'success'
        && codeqlResult
        && Number.isFinite(codeqlResult.results_count)
        && !codeqlResult.error
    const resultsText = hasCodeQLResults
        ? `${codeqlResult.results_count} result(s)`
        : 'Unavailable; CodeQL results were not retrieved successfully'

    let commentBody = [
        `:robot: Automated check results:`,
        ``,
        `|Check|Outcome|Details|`,
        `|---|---|---|`,
        `|Languages detected by GitHub Linguist|${languageDetectionStatus === 'success' ? 'completed' : 'failed'}|${detectedLanguageText}|`,
        `|CodeQL-supported languages selected|${selectedLanguagesText}|This is the configured set, not confirmation of per-language coverage|`,
        `|CodeQL languages scanned successfully|${successfulLanguagesText}|${languageResultsText}|`,
        `|Request workflow run|${workflow_run_link ? 'available' : 'unavailable'}|${workflow_run_link ? `[View workflow run](${workflow_run_link})` : 'No run link available'}|`,
        `|CodeQL workflow run|${runStatus}|${codeql_run_link ? `[CodeQL run](${codeql_run_link})` : 'No run link available'}|`,
        `|CodeQL results|${resultsText}|${codeqlError || (codeqlResult && codeqlResult.error) ? `Error: ${codeqlError || codeqlResult.error}` : ''}|`,
        ``
    ]   

    let securityBody
    if (securityScanStatus === 'success' && fs.existsSync(securityScanResult)) {
        const scanResult = fs.readFileSync(securityScanResult, 'utf8')
        securityBody = ['', 'Security scan:', scanResult]
    } else {
        securityBody = ['', `Security scan: unavailable (job ${securityScanStatus || 'did not complete'}).`]
    }

    commentBody.push.apply(commentBody, securityBody)

    const body = commentBody.join('\n')
    let comparisonBody = body
    for (const link of [workflow_run_link, codeql_run_link]) {
        if (link) comparisonBody = comparisonBody.split(link).join('[workflow run]')
    }
    await require('./post-stage-comment.js')({
        github, owner, repo, issue_number, stage: 'security-results', body, comparisonBody,
        author: commentAuthor
    })
}  
