import { expect, it } from 'vitest'
import { pageSelection, pageAfterRefresh, leadStage } from './lead-queue'

it('never carries people from a previous page into a transfer', () => {
  const first = new Set(Array.from({ length: 25 }, (_, i) => String(i)))
  const second = Array.from({ length: 25 }, (_, i) => ({ id: String(25 + i) }))
  expect(pageSelection(second, first)).toEqual({ visible: [], checked: false, mixed: false })
  first.add('30')
  expect(pageSelection(second, first)).toEqual({ visible: [{ id: '30' }], checked: false, mixed: true })
  expect(pageSelection([{ id: '30' }], first).checked).toBe(true)
  expect(pageSelection([], first).checked).toBe(false)
})

it('clamps the page after the result set shrinks', () => {
  expect(pageAfterRefresh(2, 1)).toBe(1)
  expect(pageAfterRefresh(2, 0)).toBe(1)
  expect(pageAfterRefresh(3, 10)).toBe(3)
})
it('does not present a lease as a sale', () => {
  expect(leadStage('leased', 'for_sale')).toBe('Lease on file')
  expect(leadStage('tour_booked', 'for_sale')).toBe('Appointment booked')
  expect(leadStage('leased', 'rental')).toBe('Leased')
})
