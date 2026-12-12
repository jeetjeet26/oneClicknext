import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { MetricCard } from './MetricCard'

it('shows a cost increase as a positive percentage independently of its warning color', () => {
  const html = renderToStaticMarkup(createElement(MetricCard, {
    title:'Cost per inquiry', prefix:'$', value:'60.00', previousValue:50, change:20, direction:'lower', changeLabel:'higher cost',
  }))
  expect(html).toContain('Up $10.00')
  expect(html).toContain('+20.0%')
  expect(html).toContain('higher cost')
  expect(html).toContain('text-red')
})
it('distinguishes no baseline from zero, and percentage points from percent change', () => {
  const html = (change: number | null) => renderToStaticMarkup(createElement(MetricCard,{title:'CTR', value:'5%', unit:'points',change}))
  expect(html(null)).toContain('No baseline')
  expect(html(0)).toContain('0.0 percentage points')
  expect(html(-1)).toContain('-1.0 percentage points')
})
