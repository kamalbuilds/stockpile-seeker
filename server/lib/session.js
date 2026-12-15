// NYSE regular session: 09:30 to 16:00 America/New_York, Mon to Fri, minus exchange holidays.
// ponytail: hand-kept list through Jan 2027, extend from nyse.com/markets/hours-calendars before then
const HOLIDAYS = new Set(['2026-12-25', '2027-01-01', '2027-01-18'])

function nyParts(ms) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' })
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute), weekday: p.weekday }
}

const isTradingDay = ({ date, weekday }) => weekday !== 'Sat' && weekday !== 'Sun' && !HOLIDAYS.has(date)

export function sessionAt(ms) {
  const p = nyParts(ms)
  if (isTradingDay(p) && p.minutes >= 570 && p.minutes < 960) return 'OPEN'
  return 'CLOSED'
}

// Walks back minute by minute from now to the most recent 16:00 ET on a trading day.
export function lastCloseMs(now = Date.now()) {
  let t = Math.floor(now / 60_000) * 60_000
  for (let i = 0; i < 60 * 24 * 10; i++, t -= 60_000) {
    const p = nyParts(t)
    if (p.minutes === 960 && isTradingDay(p)) return t
  }
  throw new Error('no NYSE close in the last 10 days')
}
