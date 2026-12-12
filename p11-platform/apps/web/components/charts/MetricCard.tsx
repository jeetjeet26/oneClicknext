'use client'

import { TrendingUp, TrendingDown, Minus } from 'lucide-react'

type MetricCardProps = {
  title: string
  value: string | number
  change?: number | null
  changeLabel?: string
  subtitle?: string
  prefix?: string
  suffix?: string
  icon?: React.ReactNode
  loading?: boolean
  previousValue?: number | null
  direction?: 'higher' | 'lower' | 'neutral'
  unit?: 'percent' | 'points'
}

export function MetricCard({
  title, value, change, changeLabel = 'vs prior period', subtitle,
  prefix = '', suffix = '', icon, loading = false, previousValue,
  direction = 'higher', unit = 'percent',
}: MetricCardProps) {
  if (loading) return (
    <div className="console-metric animate-pulse" role="status" aria-label={`Loading ${title}`}>
      <div className="mb-3 h-4 w-24 rounded bg-muted" />
      <div className="mb-2 h-8 w-32 rounded bg-muted" />
      <div className="h-3 w-20 rounded bg-muted" />
    </div>
  )
  const favorable = direction === 'lower' ? Number(change) < 0 : Number(change) > 0
  const tone = direction === 'neutral' || !change ? 'text-foreground'
    : favorable ? 'text-emerald-700 dark:text-emerald-300' : 'text-red-700 dark:text-red-300'
  const Trend = !change ? Minus : change > 0 ? TrendingUp : TrendingDown
  const difference = previousValue != null ? Number(value) - previousValue : null
  return (
    <div className="console-metric">
      <div className="mb-3 flex items-center justify-between">
        <h3 className="text-sm font-medium text-muted-foreground">{title}</h3>
        {icon && <span aria-hidden className="text-muted-foreground">{icon}</span>}
      </div>
      <p className="console-metric-value mb-2 tabular-nums text-foreground">
        {prefix}{typeof value === 'number' ? value.toLocaleString(undefined, { maximumFractionDigits: 2 }) : value}{suffix}
      </p>
      {change != null ? (
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm">
          <span className={`inline-flex items-center gap-1 font-medium tabular-nums ${tone}`}>
            <Trend aria-hidden size={15} />
            {difference != null && Number.isFinite(difference) && difference !== 0 &&
              <span>{difference > 0 ? 'Up' : 'Down'} {prefix}{Math.abs(difference).toFixed(2)}</span>}
            <span>{change > 0 ? '+' : ''}{change.toFixed(1)}{unit === 'points' ? ' percentage points' : '%'}</span>
          </span>
          <span className="text-xs text-muted-foreground">{changeLabel}</span>
        </div>
      ) : <p className="text-sm text-muted-foreground">{subtitle || 'No baseline'}</p>}
    </div>
  )
}
