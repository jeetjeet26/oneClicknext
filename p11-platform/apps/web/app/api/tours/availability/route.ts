import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient } from '@/utils/supabase/server'
import { createServiceClient } from '@/utils/supabase/admin'
import { validatePropertyAccess } from '@/utils/services/auth-guard'
import { calendarDayRange, validCalendarDay } from '@/utils/services/calendar-time'
import { getCalendarConfig, fetchBusyTimes, generateAvailableSlots } from '@/utils/services/google-calendar'
import { getBookingContext } from '@/utils/services/console-tour-booking'
import { openTourTimes } from '@/utils/services/console-tour-capacity'
import { teamHeaders as headers } from '@/utils/team/http'

const schema = z.object({ propertyId: z.string().uuid(), date: z.string().refine(validCalendarDay) })
const failure = (error: string, status: number) => NextResponse.json({ error }, { status, headers })

export async function GET(req: NextRequest) {
  try {
    const auth = await createClient()
    const {
      data: { user },
      error,
    } = await auth.auth.getUser()
    if (error || !user) return failure('Sign in to check availability.', 401)
    const params = schema.safeParse(Object.fromEntries(req.nextUrl.searchParams))
    if (!params.success) return failure('Choose a community and a valid date.', 400)
    const { propertyId, date } = params.data
    if (!(await validatePropertyAccess(user.id, propertyId)).authorized)
      return failure('You cannot check this community’s availability.', 403)
    const db = createServiceClient()
    const context = await getBookingContext(db, propertyId)
    if (
      !context.timezone ||
      !context.today ||
      !context.lastDate ||
      date < context.today ||
      date > context.lastDate
    )
      return failure('Check the community time zone and choose a date in the booking window.', 409)
    const calendar = await getCalendarConfig(propertyId)
    if (!calendar || calendar.token_status !== 'healthy')
      return failure('There is no connected calendar available for this community.', 409)
    if (context.timezone !== calendar.timezone)
      return failure('Calendar and community time zones differ. Check the calendar settings.', 409)
    const range = calendarDayRange(date, date, context.timezone)
    const buffer = calendar.buffer_minutes * 60000
    const [busy, tours, bookings, slots] = await Promise.all([
      fetchBusyTimes(calendar, new Date(range.start.getTime() - buffer), new Date(range.end.getTime() + buffer)),
      db
        .from('tours')
        .select('tour_time,duration_minutes', { count: 'exact' })
        .eq('property_id', propertyId)
        .eq('tour_date', date)
        .in('status', ['scheduled', 'confirmed']),
      db
        .from('tour_bookings')
        .select('scheduled_time,duration_minutes', { count: 'exact' })
        .eq('property_id', propertyId)
        .eq('scheduled_date', date)
        .in('status', ['scheduled', 'confirmed']),
      db
        .from('tour_slots')
        .select('start_time,end_time,is_available,max_bookings', { count: 'exact' })
        .eq('property_id', propertyId)
        .eq('slot_date', date)
        .order('id'),
    ])
    if (
      [tours, bookings, slots].some(
        (result) => result.error || !result.data || result.count !== result.data.length,
      )
    )
      return failure('The full tour schedule could not be checked.', 503)
    const candidates = generateAvailableSlots(date, { ...calendar, tour_duration_minutes: 30 }, busy)
    const times = openTourTimes(
      candidates,
      [
        ...(tours.data || []).map((t) => ({ at: t.tour_time, minutes: t.duration_minutes })),
        ...(bookings.data || []).map((t) => ({ at: t.scheduled_time, minutes: t.duration_minutes })),
      ],
      slots.data || [],
    )
    return NextResponse.json({ date, timezone: context.timezone, times }, { headers })
  } catch {
    return failure('Could not confirm calendar availability. Try again.', 503)
  }
}
