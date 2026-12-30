// Pure, deterministic drafting of a client report narrative from saved report evidence.
// No server-only imports and no database calls: the output is an editable draft only.
import type { CommunityModel } from '@/utils/community-model'
import type { OutcomeDirection } from '@/utils/intelligence/contracts'
import { outcomeLabels, outcomeScope, tracksLeases } from './outcome-scope'

export type NarrativeBiReport = {
  totals: { spend: number | null; clicks: number }
  coverage: {
    records: number; observedDays: number; requestedDays: number; comparable?: boolean; comparisonReason?: string | null; currencyKnown?: boolean
    complete?: boolean; sources?: ReadonlyArray<{ complete: boolean }>
  }
  comparison: { changes: { spend?: number | null; clicks?: number | null } } | null
}
export type NarrativeFunnel = { inquiries: number; booked: number; leases: number }
export type NarrativeGoal = { metric: string; target: number; type: string }
export type NarrativeDecision = {
  title: string; targetMetric: string; status: 'approved' | 'implemented' | 'measured'
  outcomeDirection?: OutcomeDirection | null; result?: string
}
export type NarrativeInput = {
  propertyName: string
  month: string
  model?: CommunityModel
  biReport: NarrativeBiReport | null
  funnel: NarrativeFunnel | null
  previousFunnel: NarrativeFunnel | null
  completedWork: Array<{ title: string }>
  goals: NarrativeGoal[]
  approvedDecisions: NarrativeDecision[]
}
export type ExecutiveNarrative = { summary: string; nextSteps: string; caveats: string[] }

const SUMMARY_MAX = 4000, NEXT_MAX = 2000
const n = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 })
const plural = (count: number, one: string, many = one + 's') => `${n.format(count)} ${count === 1 ? one : many}`
const oneLine = (value: string, max: number) => {
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text
}
const change = (value: number | null | undefined) =>
  value == null || !Number.isFinite(value) ? null : `${value > 0 ? 'up' : value < 0 ? 'down' : 'unchanged'}${value ? ' ' + Math.abs(Math.round(value)) + '%' : ''}`
function cap(lines: string[], max: number) {
  let out = ''
  for (const line of lines) {
    const next = out ? out + '\n\n' + line : line
    if (next.length > max) {
      const room = max - out.length - (out ? 2 : 0)
      if (room > 20) out = (out ? out + '\n\n' : '') + line.slice(0, room - 1).trimEnd() + '…'
      break
    }
    out = next
  }
  return out
}
const monthLabel = (month: string) => {
  const parsed = Date.parse(month.length === 7 ? month + '-01T12:00:00Z' : month + 'T12:00:00Z')
  return Number.isFinite(parsed) ? new Date(parsed).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }) : month
}
const DIRECTION_TEXT: Record<OutcomeDirection, string> = {
  improved: 'improved', flat: 'showed no clear change', regressed: 'regressed', inconclusive: 'was inconclusive',
}

export function composeExecutiveNarrative(input: NarrativeInput): ExecutiveNarrative {
  const scope = outcomeScope(input.model)
  const labels = outcomeLabels(scope)
  const bookedLabel = labels.booked.toLowerCase()
  const caveats: string[] = []
  const summary: string[] = []
  const period = monthLabel(input.month)
  const name = oneLine(input.propertyName || 'This community', 200)

  // Marketing activity, strictly from captured records and their coverage.
  const bi = input.biReport
  if (!bi || bi.coverage.records === 0 || bi.coverage.observedDays === 0) {
    summary.push(`${name} · ${period}: no advertising records were captured for this month, so paid media activity cannot be summarized. This does not mean there was no activity.`)
    caveats.push('No advertising records were captured for this month. Missing records are unknown activity, not zero.')
  } else {
    const parts = [`${plural(bi.totals.clicks, 'recorded click')}`]
    if (bi.totals.spend !== null && bi.coverage.currencyKnown !== false) parts.unshift(`${usd.format(bi.totals.spend)} USD in recorded spend`)
    else caveats.push('Spend is omitted because its currency could not be confirmed.')
    const partial = bi.coverage.observedDays < bi.coverage.requestedDays
    summary.push(`${name} · ${period}: advertising records show ${parts.join(' and ')} across ${bi.coverage.observedDays} of ${bi.coverage.requestedDays} days with records.`)
    if (partial) caveats.push(`Marketing records cover ${bi.coverage.observedDays} of ${bi.coverage.requestedDays} days. Totals reflect recorded dates only.`)
    // Material coverage qualifications belong in the editable summary itself, not only in caveats.
    const qualifications: string[] = []
    if (partial) qualifications.push(`Records exist for only ${bi.coverage.observedDays} of ${bi.coverage.requestedDays} days, so these totals are not full-month figures.`)
    const sources = bi.coverage.sources ?? []
    const incompleteSources = sources.filter(s => !s.complete).length
    if (bi.coverage.complete === false && incompleteSources > 0)
      qualifications.push(`${n.format(incompleteSources)} of ${plural(sources.length, 'advertising account')} ${incompleteSources === 1 ? 'has' : 'have'} records for only part of the period, so totals may understate activity for ${incompleteSources === 1 ? 'that account' : 'those accounts'}.`)
    else if (bi.coverage.complete === false && !partial)
      qualifications.push('Account-level coverage is incomplete for this period, so totals may understate activity.')
    if (bi.coverage.complete === false) caveats.push('Some advertising accounts have records for only part of the period.')
    const changes = bi.comparison && bi.coverage.comparable !== false ? bi.comparison.changes : null
    const clicks = change(changes?.clicks), spend = bi.totals.spend !== null ? change(changes?.spend) : null
    if (changes && (clicks || spend) && !bi.coverage.comparisonReason)
      summary.push(`Compared with the previous period, ${[clicks && `clicks were ${clicks}`, spend && `spend was ${spend}`].filter(Boolean).join(' and ')}. These are concurrent changes, not proof of cause.`)
    else {
      const reason = bi.coverage.comparisonReason || 'A reliable comparison with the previous period was unavailable.'
      caveats.push(reason)
      if (bi.coverage.comparisonReason) qualifications.push(`No previous-period comparison is shown: ${oneLine(bi.coverage.comparisonReason, 300)}`)
    }
    if (qualifications.length) summary.splice(1, 0, `Coverage note: ${qualifications.join(' ')}`)
  }

  // Recorded community outcomes with transaction-accurate labels.
  const f = input.funnel
  if (f) {
    const items = [plural(f.inquiries, 'recorded inquiry', 'recorded inquiries'), `${n.format(f.booked)} ${bookedLabel}`]
    if (tracksLeases(scope)) items.push(plural(f.leases, 'recorded lease'))
    let line = `Recorded outcomes for inquiries in this period: ${items.join(', ')}.`
    const p = input.previousFunnel
    if (p) line += ` The previous period recorded ${plural(p.inquiries, 'inquiry', 'inquiries')} and ${n.format(p.booked)} ${bookedLabel}.`
    summary.push(line)
    caveats.push('Recorded outcomes can be incomplete and may mature after the month closes.')
  } else caveats.push('Recorded inquiry outcomes were unavailable for this report.')

  if (input.completedWork.length) {
    const titles = input.completedWork.slice(0, 5).map(w => oneLine(w.title, 120)).filter(Boolean)
    summary.push(`The team completed ${plural(input.completedWork.length, 'piece', 'pieces')} of work this month${titles.length ? ': ' + titles.join('; ') : ''}.`)
  }
  summary.push('Marketing and outcome records come from separate systems and are not joined; they do not establish that a campaign caused an outcome.')

  // Next steps: approved, implemented and measured decisions only.
  const next: string[] = []
  const decisions = input.approvedDecisions.filter(d => ['approved', 'implemented', 'measured'].includes(d.status)).slice(0, 6)
  for (const d of decisions) {
    const title = oneLine(d.title, 200), metric = oneLine(d.targetMetric, 120)
    if (d.status === 'approved') next.push(`• Carry out approved work: ${title} (measure: ${metric}).`)
    else if (d.status === 'implemented') next.push(`• Measure recently implemented work: ${title} against ${metric}.`)
    else {
      const direction = d.outcomeDirection ? ` The measured outcome ${DIRECTION_TEXT[d.outcomeDirection]}.` : ''
      const result = d.result?.trim() ? ` Result: ${oneLine(d.result, 300)}` : ''
      next.push(`• Review measured work: ${title} (${metric}).${direction}${result}`)
    }
  }
  if (input.goals.length) next.push(`• Track progress against captured goals: ${input.goals.slice(0, 5).map(g => oneLine(g.metric, 80)).join(', ')}.`)
  if (!bi || bi.coverage.observedDays < bi.coverage.requestedDays || bi.coverage.complete === false) next.push('• Confirm connected advertising accounts so next month’s report has complete coverage.')
  if (!next.length) next.push('• Review this month’s results with the team and agree on next month’s priorities.')

  let summaryText = cap(summary, SUMMARY_MAX)
  if (summaryText.length < 10) summaryText = `${name} · ${period}: report evidence summary.`
  return { summary: summaryText, nextSteps: cap(next, NEXT_MAX), caveats: [...new Set(caveats)] }
}
