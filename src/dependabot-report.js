const SEVERITY_LABELS = [
  ['critical', 'Critical'],
  ['high', 'High'],
  ['moderate', 'Moderate'],
  ['low', 'Low'],
  ['unknown', 'Unknown severity']
]

module.exports = ({results, unavailableReason, forkOwner, forkRepo}) => {
  const alertUrl = `https://github.com/${forkOwner}/${forkRepo}/security/dependabot`

  if (unavailableReason) {
    return [
      ':robot: Dependabot check could not complete: ⚠️',
      '',
      'Dependabot alert results are unavailable.',
      `${unavailableReason} No alert count is available; this must not be interpreted as zero alerts.`,
      '',
      `Use this [link](${alertUrl}) to verify the alerts.`
    ].join('\n')
  }

  if (!results || !Number.isSafeInteger(results.totalAlerts) || !results.alertCountsBySeverity) {
    throw new Error('Dependabot alert results were incomplete')
  }

  const counts = {}
  for (const [severity] of SEVERITY_LABELS) {
    const count = results.alertCountsBySeverity[severity]
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error(`Dependabot alert results were incomplete: ${severity} count was invalid`)
    }
    counts[severity] = count
  }

  const countedAlerts = Object.values(counts).reduce((total, count) => total + count, 0)
  if (countedAlerts !== results.totalAlerts) {
    throw new Error('Dependabot alert results were incomplete: severity counts did not match the total')
  }

  const status = results.totalAlerts === 0 ? '✅' : '⚠️'
  return [
    `:robot: Check completed with result: ${status}`,
    '',
    `Found ${results.totalAlerts} open Dependabot alerts:`,
    ...SEVERITY_LABELS.map(([severity, label]) => `${label}: ${counts[severity]}`),
    '',
    `Use this [link](${alertUrl}) to verify the alerts.`
  ].join('\n')
}
