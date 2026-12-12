import { it, expect } from 'vitest'
import { openTourTimes } from './console-tour-capacity'
import { consoleBookingSchema } from './console-tour-booking'

const candidates = ['09:00', '09:30', '10:00', '10:30'].map((time) => ({ time, available: time !== '10:30' }))
it('excludes busy calendar and overlapping staff or widget reservations', () => {
  expect(openTourTimes(candidates, [{ at: '09:15:00', minutes: 45 }], [])).toEqual(['10:00'])
})
it('honors slot capacity, duration and explicit closures', () => {
  const slot = { start_time: '09:00:00', end_time: '09:30:00', is_available: true, max_bookings: 2 }
  expect(
    openTourTimes(
      candidates,
      [{ at: '09:00:00', minutes: 30 }],
      [
        slot,
        { ...slot, start_time: '09:30:00', end_time: '09:50:00' },
        { ...slot, start_time: '10:00:00', end_time: '11:00:00', is_available: false },
      ],
    ),
  ).toEqual(['09:00'])
})
it('omitting confirmation does not opt into messaging', () => {
  expect(
    consoleBookingSchema.parse({
      requestId: 'fe850000-0000-4000-8000-000000000201',
      tourDate: '2099-10-01',
      tourTime: '10:30',
    }).sendConfirmation,
  ).toBe(false)
})
