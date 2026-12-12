/** UTC is the console reporting calendar. Imported day labels stay in their source calendar. */
export const DAY_MS = 86_400_000
export const isoDay = (date: Date) => date.toISOString().slice(0, 10)
export const addUtcDays = (day: string, delta: number) => isoDay(new Date(Date.parse(day) + delta * DAY_MS))

export function completedPeriod(days = 30, now = new Date()) {
  if (!Number.isSafeInteger(days) || days < 1) throw Error('Choose a positive number of completed days.')
  const today = isoDay(now)
  return {
    start: addUtcDays(today, -days),
    end: addUtcDays(today, -1),
    priorStart: addUtcDays(today, -days * 2),
    priorEnd: addUtcDays(today, -days - 1),
  }
}

type Query = Pick<URLSearchParams, 'get'>
export function isCalendarDay(value: string | null): value is string {
  return !!value && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && isoDay(new Date(value)) === value
}

export function readReportScope(query: Query, propertyId: string) {
  const start = query.get('start')
  const end = query.get('end')
  const valid = isCalendarDay(start) && isCalendarDay(end) && start <= end &&
    end <= isoDay(new Date()) && Date.parse(end) - Date.parse(start) <= 365 * DAY_MS
  const rawChannel = query.get('channel')
  const channel = rawChannel && /^[a-z][a-z0-9_]{0,49}$/.test(rawChannel) ? rawChannel : 'all'
  const account = query.get('account')
  const same = !query.get('propertyId') || query.get('propertyId') === propertyId
  const defaults = completedPeriod()
  return {
    propertyId,
    start: valid ? start : defaults.start,
    end: valid ? end : defaults.end,
    channel,
    account: same && account != null && account.length <= 100 && channel && channel !== 'all' ? account : 'all',
    compare: query.get('compare') !== 'false',
  }
}
export type ReportScope = ReturnType<typeof readReportScope>
export type ReportLink = Pick<ReportScope, 'propertyId' | 'start' | 'end'> & Partial<ReportScope>
function scopeParams(scope: ReportLink) {
  const params = new URLSearchParams({ propertyId: scope.propertyId, start: scope.start, end: scope.end })
  if (scope.channel && scope.channel !== 'all') {
    params.set('channel', scope.channel)
    if (scope.account != null && scope.account !== 'all') params.set('account', scope.account)
  }
  if (scope.compare === false) params.set('compare', 'false')
  return params
}
export function reportHref(section: string, scope: ReportLink) {
  return '/dashboard/intelligence?section=' + encodeURIComponent(section) + '&' + scopeParams(scope)
}
export function connectionsHref(scope: ReportLink) {
  return '/dashboard/pipelines?' + scopeParams(scope) + '#connections'
}
