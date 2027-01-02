const REMINDER_HOUR = 17
// Each phone has its own minute of that hour. People who share an address share Jupiter's limit too, and a reminder on the stroke of five would send them all to it at once.
export const SPREAD_MINUTES = 60
export const reminderMinute = (saved: string | undefined, random = Math.random()) =>
  saved !== undefined && /^[1-5]?\d$/.test(saved) ? Number(saved) : Math.floor(random * SPREAD_MINUTES)

// The next Fridays at REMINDER_HOUR and this phone's minute, local time that are still ahead and not already made, `fridays` of them.
// Local calendar fields, never millisecond arithmetic, so a DST week cannot move the hour.
export function fridayReminderTimes(now: number, made: ReadonlySet<string>, weekOf: (ms: number) => string, fridays: number, minute = 0): number[] {
  const d = new Date(now)
  const toFriday = (5 - d.getDay() + 7) % 7
  const out: number[] = []
  for (let i = 0; out.length < fridays && i <= fridays + made.size; i++) {
    const at = new Date(d.getFullYear(), d.getMonth(), d.getDate() + toFriday + 7 * i, REMINDER_HOUR, minute).getTime()
    if (at > now && !made.has(weekOf(at))) out.push(at)
  }
  return out
}
