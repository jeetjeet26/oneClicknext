import { it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'
const { auth, allowed, service, booking, calendar, busy, slots } = vi.hoisted(() => ({
  auth: vi.fn(),
  allowed: vi.fn(),
  service: vi.fn(),
  booking: vi.fn(),
  calendar: vi.fn(),
  busy: vi.fn(),
  slots: vi.fn(),
}))
vi.mock('@/utils/supabase/server', () => ({ createClient: async () => ({ auth: { getUser: auth } }) }))
vi.mock('@/utils/services/auth-guard', () => ({ validatePropertyAccess: allowed }))
vi.mock('@/utils/supabase/admin', () => ({ createServiceClient: service }))
vi.mock('@/utils/services/console-tour-booking', () => ({ getBookingContext: booking }))
vi.mock('@/utils/services/google-calendar', () => ({
  getCalendarConfig: calendar,
  fetchBusyTimes: busy,
  generateAvailableSlots: slots,
}))
import { GET } from './route'

const propertyId = 'ee850000-0000-4000-8000-000000000201'
const request = (date = '2099-02-02') =>
  new NextRequest('http://localhost/api/tours/availability?propertyId=' + propertyId + '&date=' + date)
beforeEach(() => {
  vi.clearAllMocks()
  auth.mockResolvedValue({ data: { user: { id: 'staff' } } })
  allowed.mockResolvedValue({ authorized: true })
  booking.mockResolvedValue({ timezone: 'America/Los_Angeles', today: '2099-02-01', lastDate: '2099-03-01' })
  calendar.mockResolvedValue({
    token_status: 'healthy',
    buffer_minutes: 15,
    timezone: 'America/Los_Angeles',
    tour_duration_minutes: 45,
  })
  busy.mockResolvedValue([])
  slots.mockReturnValue([
    { time: '10:00', available: true },
    { time: '10:30', available: true },
    { time: '11:00', available: true },
  ])
  service.mockReturnValue({
    from: (name: string) => {
      const data = name === 'tour_bookings' ? [{ scheduled_time: '10:15:00', duration_minutes: 30 }] : []
      const builder = {
        select: () => builder,
        eq: () => builder,
        in: () => builder,
        order: () => builder,
        count: data.length,
        data,
      }
      return builder
    },
  })
})
it('checks staff authority before reading internal reservations or provider availability', async () => {
  allowed.mockResolvedValue({ authorized: false })
  expect((await GET(request())).status).toBe(403)
  expect(service).not.toHaveBeenCalled()
  expect(calendar).not.toHaveBeenCalled()
})
it('does not fetch external availability for malformed or out of range dates', async () => {
  expect((await GET(request('2099-02-31'))).status).toBe(400)
  expect((await GET(request('2099-03-31'))).status).toBe(409)
  expect(busy).not.toHaveBeenCalled()
})
it('excludes conflicts and returns only times without calendar details', async () => {
  const result = await GET(request())
  expect(result.status).toBe(200)
  expect(slots).toHaveBeenCalledWith('2099-02-02', expect.objectContaining({ tour_duration_minutes: 30 }), [])
  expect(await result.json()).toEqual({ date: '2099-02-02', timezone: 'America/Los_Angeles', times: ['11:00'] })
  expect(result.headers.get('cache-control')).toContain('no-store')
})
it('does not offer times when the provider is offline or schedules use different time zones', async () => {
  calendar.mockResolvedValueOnce(null).mockResolvedValueOnce({ token_status: 'healthy', timezone: 'UTC' })
  expect((await GET(request())).status).toBe(409)
  expect((await GET(request())).status).toBe(409)
  expect(busy).not.toHaveBeenCalled()
  busy.mockRejectedValue(new Error('provider error'))
  expect((await GET(request())).status).toBe(503)
})
