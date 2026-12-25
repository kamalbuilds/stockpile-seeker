const REMINDER_HOUR = 17

// The next Fridays at REMINDER_HOUR local time that are still ahead and not already made, `fridays` of them.
// Local calendar fields, never millisecond arithmetic, so a DST week cannot move the hour.
export function fridayReminderTimes(now: number, made: ReadonlySet<string>, weekOf: (ms: number) => string, fridays: number): number[] {
  const d = new Date(now)
  const toFriday = (5 - d.getDay() + 7) % 7
  const out: number[] = []
  for (let i = 0; out.length < fridays && i <= fridays + made.size; i++) {
    const at = new Date(d.getFullYear(), d.getMonth(), d.getDate() + toFriday + 7 * i, REMINDER_HOUR).getTime()
    if (at > now && !made.has(weekOf(at))) out.push(at)
  }
  return out
}
