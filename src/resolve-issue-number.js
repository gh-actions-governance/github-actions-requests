module.exports = ({ dispatchIssueNumber, eventIssueNumber }) => {
  const candidate = dispatchIssueNumber !== undefined
    && dispatchIssueNumber !== null
    && dispatchIssueNumber !== ''
    ? dispatchIssueNumber
    : eventIssueNumber
  const value = typeof candidate === 'number' ? String(candidate) : candidate

  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) {
    throw new Error('Issue number must be a positive integer')
  }

  const issueNumber = Number(value)
  if (!Number.isSafeInteger(issueNumber)) {
    throw new Error('Issue number must be a safe integer')
  }

  return issueNumber
}
