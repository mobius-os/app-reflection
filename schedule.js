// The weekly run day and time as the owner sees them, and the cron the
// platform stores. Days are cron's: 0 is Sunday.

export const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

// The platform returns either a zone-owned wall-clock cron (with its timezone)
// or a plain cron in the server's timezone (UTC). Both become a local day and
// "HH:MM"; `day` is null for a daily schedule left from an earlier version.
export function scheduleSlot(schedule, now = new Date()) {
  const cron = schedule?.zone_cron || schedule?.cron || ''
  const match = /^(\d{1,2}) (\d{1,2}) \* \* (\*|[0-7])$/.exec(cron.trim())
  if (!match) return null
  const [minute, hour] = [Number(match[1]), Number(match[2])]
  let day = match[3] === '*' ? null : Number(match[3]) % 7
  const clock = (h, m) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  if (schedule.zone_cron) return { day, time: clock(hour, minute) }
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute))
  if (day !== null) day = (day + at.getDay() - at.getUTCDay() + 7) % 7
  return { day, time: clock(at.getHours(), at.getMinutes()) }
}

export function slotLabel(slot) {
  if (!slot) return null
  return slot.day === null ? slot.time : `${DAYS[slot.day]} ${slot.time}`
}

export function weeklyCron(day, time) {
  const [hour, minute] = String(time).split(':').map(Number)
  return `${minute} ${hour} * * ${day}`
}
