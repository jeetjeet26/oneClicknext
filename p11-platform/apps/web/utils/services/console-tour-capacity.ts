import type { AvailableSlot } from './google-calendar'

// Match check_tour_capacity for a 30-minute console tour. The booking transaction
// still makes the authoritative capacity check, including concurrent reservations.
type Reservation = { at: string; minutes: number | null }
type Slot = { start_time: string; end_time: string; is_available: boolean | null; max_bookings: number | null }
function clock(value: string) {
  const [hours, minutes, seconds = '0'] = value.split(':').map(Number)
  return hours * 60 + minutes + Number(seconds) / 60
}
export function openTourTimes(candidates: AvailableSlot[], appointments: Reservation[], slots: Slot[]) {
  return candidates
    .filter(({ available, time }) => {
      if (!available) return false
      const start = clock(time),
        end = start + 30
      const slot = slots.find((s) => clock(s.start_time) === start)
      if (slot && (!slot.is_available || clock(slot.end_time) < end)) return false
      const occupied = appointments.filter(
        (row) => clock(row.at) < end && clock(row.at) + (row.minutes ?? 30) > start,
      ).length
      return occupied < Math.max(1, slot?.max_bookings ?? 1)
    })
    .map((slot) => slot.time)
}
