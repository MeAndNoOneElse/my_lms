import { googleRequest } from './google'

const clock = new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit' })

export function calendarEvent({ start, end, allDay = false, ...details }) {
  const startsAt = new Date(allDay ? `${start}T00:00:00` : start)
  if (!start || Number.isNaN(startsAt.getTime())) return null
  const endsAt = end && new Date(allDay ? `${end}T00:00:00` : end)
  return { ...details, allDay, start, startsAt, endsAt: endsAt > startsAt ? endsAt : null }
}

export function overlapsCalendarDay(event, day, nextDay) {
  return event.startsAt < nextDay && (event.endsAt ? event.endsAt > day : event.startsAt >= day)
}

export function calendarEventTime(event, day) {
  if (event.allDay) return 'Весь день'
  if (event.startsAt < day) return 'Продолжается'
  return clock.format(event.startsAt)
}

export function compareCalendarEvents(a, b) {
  return Number(b.allDay) - Number(a.allDay) || a.startsAt - b.startsAt
}

export async function loadGoogleEvents(signal) {
  const status = await googleRequest('status', { signal })
  if (!status.calendar_enabled || status.calendar !== 'connected' || !status.calendar_id || !status.last_synced_at) return []
  const { events } = await googleRequest('events', { signal })
  return events.map(({ id, title, start, end, all_day }) =>
    calendarEvent({ id, title, start, end, allDay: all_day, source: 'google' })
  ).filter(Boolean)
}
