module.exports = ({jobs, languages, workflowConclusion}) => {
  const languageResults = languages.map(language => {
    const job = jobs.find(candidate => candidate.name === `Analyze (${language})`)
    if (!job) {
      return {language, status: 'not reported'}
    }

    if (job.status !== 'completed') {
      return {language, status: job.status || 'unknown'}
    }

    return {language, status: job.conclusion || 'unknown'}
  })
  const successfulLanguages = languageResults
    .filter(result => result.status === 'success')
    .map(result => result.language)
  const scanStatus = successfulLanguages.length > 0
    && successfulLanguages.length === languages.length
    && workflowConclusion === 'success'
    ? 'success'
    : successfulLanguages.length > 0
      ? 'partial'
      : 'failure'

  return {
    languageResults,
    successfulLanguages,
    scanStatus,
    scanResult: successfulLanguages.length > 0 ? 0 : 1
  }
}
