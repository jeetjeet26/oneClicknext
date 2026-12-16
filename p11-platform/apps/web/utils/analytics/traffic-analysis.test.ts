import { describe, expect, it } from 'vitest'
import {
  analyzeTraffic, previousTrafficPeriod, sameTrafficSource, trafficSchema, type Traffic,
} from './traffic-analysis'

const start = '2024-03-01', end = '2024-03-02'
const row = (channel: string, sessions: number, engaged: number, keyEvents: number) =>
  ({ channel, sessions, engaged, keyEvents })
const traffic = (overrides: Partial<Traffic> = {}): Traffic => ({
  accountId: '123', name: 'Website', timeZone: 'America/Los_Angeles', active: true,
  lastSyncedAt: '2024-03-03T08:01:00Z', days: 2,
  channels: [row('Organic Search', 300, 210, 30), row('Paid Search', 100, 40, 2)],
  ...overrides,
})

describe('Analytics reporting windows', () => {
  it('places an equal, non-overlapping range immediately before the requested dates', () => {
    expect(previousTrafficPeriod(start, end)).toEqual({ start: '2024-02-28', end: '2024-02-29' })
    expect(previousTrafficPeriod('2026-01-01', '2026-01-01')).toEqual({ start: '2025-12-31', end: '2025-12-31' })
    expect(() => previousTrafficPeriod('2025-02-29', '2025-03-02')).toThrow()
    expect(() => previousTrafficPeriod(end, start)).toThrow()
    expect(() => previousTrafficPeriod('2024-01-01', '2025-01-01')).toThrow()
  })

  it('retains scoped RPC fields and compares paths independent of ordering', () => {
    const scoped = traffic({
      accountId: '123:' + 'a'.repeat(32), scope: { host: 'example.com', paths: ['/a', '/b'] },
    })
    expect(trafficSchema.parse(scoped)).toEqual(scoped)
    expect(sameTrafficSource(scoped, { ...scoped, scope: { host: 'example.com', paths: ['/b', '/a'] } })).toBe(true)
    for (const scope of [null, { host: 'other.example.com', paths: ['/a', '/b'] }, { host: 'example.com', paths: ['/c'] }]) {
      expect(analyzeTraffic(scoped, { ...scoped, scope }, start, end).comparable).toBe(false)
    }
    expect(analyzeTraffic({ ...scoped, scope: null }, null, start, end).currentUsable).toBe(false)
  })

  it('preserves fractional key events and rejects invalid or duplicate RPC metrics', () => {
    const valid = row('Direct', 300, 100, 2.5)
    expect(trafficSchema.parse(traffic({ channels: [valid] })).channels).toEqual([valid])
    for (const channels of [[valid, valid], [{ ...valid, sessions: -1 }], [{ ...valid, engaged: 1.4 }],
      [{ ...valid, keyEvents: Infinity }], [{ ...valid, sessions: '300' }]]) {
      expect(trafficSchema.safeParse(traffic({ channels } as Partial<Traffic>)).success).toBe(false)
    }
  })
})

describe('GA4 traffic quality', () => {
  it('weights engagement by sessions, keeps repeated event frequency uncapped and computes paid minus organic', () => {
    const report = analyzeTraffic(traffic({ channels: [
      row('Paid Search', 100, 50, 200.5), row('Paid Social', 300, 210, 119.5),
      row('Organic Search', 200, 100, 250), row('Direct', 400, 200, 50),
    ] }), null, start, end)
    expect(report.totals).toMatchObject({
      sessions: 1000, engaged: 560, keyEvents: 620, engagementRatePct: 56, keyEventsPer100Sessions: 62,
    })
    expect(report.paid).toMatchObject({ sessionSharePct: 40, engagementRatePct: 65, keyEventsPer100Sessions: 80 })
    expect(report.organic?.keyEventsPer100Sessions).toBe(125)
    expect(report.channels[0].keyEventsPer100Sessions).toBe(200.5)
    expect(report.contrast).toEqual({ engagementRatePp: 15, keyEventsPer100Sessions: -45 })
    expect(report.limitations.join(' ')).toMatch(/repeat.*Google Ads.*Meta/)
    expect(report.comparable).toBe(false)
  })

  it('uses only known ad and organic channel groups and keeps other sessions in totals', () => {
    const paid = ['Display', 'Paid Other', 'Audio', 'Cross-network', 'Paid Shopping', 'Paid Video']
    const organic = ['Organic Social', 'Organic Video', 'Organic Shopping']
    const other = ['Email', 'Direct', 'Unassigned', 'Referral', 'Affiliates', 'Unpaid Search', '(other)', 'AI Assistant']
    const channels = [...paid, ...organic, ...other].map(name => row(name, 100, 40, 10))
    const report = analyzeTraffic(traffic({ channels }), null, start, end)
    expect(report.paid?.sessions).toBe(600)
    expect(report.organic?.sessions).toBe(300)
    expect(report.totals.sessions).toBe(1700)
    expect(analyzeTraffic(traffic({ channels: [row('Direct', 150, 60, 8)] }), null, start, end))
      .toMatchObject({ paid: null, organic: null, contrast: null })
  })

  it('compares like channels by name and uses percentage points and absolute event-frequency differences', () => {
    const previous = traffic({ channels: [row('Paid Search', 200, 120, 20), row('Organic Search', 200, 120, 0)] })
    const report = analyzeTraffic(traffic(), previous, start, end)
    expect(report).toMatchObject({ currentDays: 2, previousDays: 2, comparable: true })
    expect(report.totals.delta).toEqual({
      sessionsPct: 0, engagedPct: 100 * 10 / 240, keyEventsPct: 60, engagementRatePp: 2.5, keyEventsPer100Sessions: 3,
    })
    expect(report.channels[0].delta).toMatchObject({ sessionsPct: 50, keyEventsPct: null, engagementRatePp: 10 })
    expect(report.channels[1].delta).toEqual(report.paid?.delta)
    expect(report.paid?.delta).toMatchObject({ sessionsPct: -50, engagementRatePp: -20, keyEventsPer100Sessions: -8 })
  })

  it('keeps descriptive counts but no rates for an empty denominator', () => {
    const report = analyzeTraffic(traffic({ channels: [row('Paid Social', 0, 0, 3)] }), traffic(), start, end)
    expect(report.totals).toMatchObject({
      sessions: 0, keyEvents: 3, engagementRatePct: null, keyEventsPer100Sessions: null, sessionSharePct: null, delta: null,
    })
    expect(report.currentUsable).toBe(false)
    expect(report.signals).toEqual([])
  })

  it('withholds deltas and guidance for paused, incomplete, inconsistent, or still-open periods', () => {
    for (const incomplete of [
      traffic({ active: false }), traffic({ days: 1 }), traffic({ lastSyncedAt: null }),
      traffic({ timeZone: 'Unknown' }), traffic({ lastSyncedAt: '2024-03-03T07:59:59Z' }),
      traffic({ channels: [row('Direct', 100, 101, 25)] }), traffic({ channels: [row('Direct', 99, 30, 0)] }),
    ]) {
      const report = analyzeTraffic(incomplete, traffic(), start, end)
      expect(report).toMatchObject({
        currentUsable: false, comparable: false, totals: { delta: null }, contrast: null, signals: [],
      })
      expect(report.channels.every(channel => channel.delta === null)).toBe(true)
      expect(report.limitations.length).toBeGreaterThan(0)
    }
  })

  it('withholds only period changes for absent, mismatched, sparse or partial baselines', () => {
    for (const prior of [null, traffic({ days: 1 }), traffic({ accountId: '456' }), traffic({ active: false }),
      traffic({ timeZone: 'UTC' }), traffic({ lastSyncedAt: '2024-03-03T08:03:00Z' }),
      traffic({ channels: [row('Direct', 99, 60, 0)] })]) {
      const report = analyzeTraffic(traffic(), prior, start, end)
      expect(report).toMatchObject({ currentUsable: true, comparable: false, totals: { delta: null } })
      expect(report.contrast).toBeTruthy()
      expect(report.paid?.delta).toBeNull()
    }
    const off = analyzeTraffic(traffic(), traffic(), start, end, { compare: false })
    expect(off).toMatchObject({ comparable: false, previousDays: null, totals: { delta: null } })
    expect(off.limitations.join(' ')).not.toContain('preceding')
  })

  it('requires sufficient sessions on both sides and never fills a missing channel with zero', () => {
    const sparse = traffic({ channels: [row('Paid Search', 99, 1, 0), row('Direct', 100, 90, 100)] })
    for (const [a, b] of [[sparse, traffic()], [traffic(), sparse]]) {
      const report = analyzeTraffic(a, b, start, end)
      expect(report.comparable).toBe(true)
      expect(report.paid?.delta).toBeNull()
      expect(report.channels.every(channel => channel.delta === null)).toBe(true)
    }
    const report = analyzeTraffic(sparse, null, start, end)
    expect(report.signals).toEqual([])
    expect(report.contrast).toBeNull()
  })

  it('checks a channel against the pooled remainder, with bounded and actionable findings', () => {
    const report = analyzeTraffic(traffic(), null, start, end)
    expect(report.signals.map(signal => signal.title)).toEqual([
      'Lower engagement in Paid Search', 'Fewer key events per 100 sessions in Paid Search',
    ])
    expect(report.signals[0].detail).toContain('70.0%')
    expect(report.signals[1].detail).toContain('10.00 for all other channels combined')
    expect(report.signals[1].action).toContain('contact and tour')
    const lowVolume = traffic({ channels: [row('Direct', 100, 60, 2), row('Organic Search', 100, 60, 0)] })
    expect(analyzeTraffic(lowVolume, null, start, end).signals).toEqual([])
  })

  it('flags unmeasured events and mixed trends without inventing leads or campaign causes', () => {
    const current = traffic({ channels: [row('Direct', 500, 250, 0)] })
    const report = analyzeTraffic(current, traffic(), start, end)
    expect(report.signals.map(signal => signal.title)).toEqual(['No key events recorded', 'More sessions with lower engagement'])
    expect(report.signals[1].detail).toContain('25.0%')
    expect(report.signals[1].detail).toContain('12.5 percentage points')
    expect(JSON.stringify(report.signals)).not.toMatch(/leads|caused|conversions|campaign/i)
  })
})
