// NYSE regular core sessions; schedule verified against https://www.nyse.com/trade/hours-calendars
// Verified through 2028; refresh before 2029. Not an extended-hours calendar.
const HOLIDAYS = new Set([
  '2026-01-01', '2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25',
  '2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24',
  '2028-01-17', '2028-02-21', '2028-04-14', '2028-05-29', '2028-06-19', '2028-07-04', '2028-09-04', '2028-11-23', '2028-12-25',
])
const EARLY_CLOSES = new Set(['2026-11-27', '2026-12-24', '2027-11-26', '2028-07-03', '2028-11-24'])
const closeMinutes = ({ date }) => EARLY_CLOSES.has(date) ? 780 : 960

function nyParts(ms) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short' })
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, minutes: Number(p.hour) * 60 + Number(p.minute), weekday: p.weekday }
}

const isTradingDay = ({ date, weekday }) => weekday !== 'Sat' && weekday !== 'Sun' && !HOLIDAYS.has(date)

export function sessionAt(ms) {
  const p = nyParts(ms)
  if (isTradingDay(p) && p.minutes >= 570 && p.minutes < closeMinutes(p)) return 'OPEN'
  return 'CLOSED'
}

// Walks back minute by minute from now to the most recent scheduled NYSE equities core close.
export function lastCloseMs(now = Date.now()) {
  let t = Math.floor(now / 60_000) * 60_000
  for (let i = 0; i < 60 * 24 * 10; i++, t -= 60_000) {
    const p = nyParts(t)
    if (p.minutes === closeMinutes(p) && isTradingDay(p)) return t
  }
  throw new Error('no NYSE close in the last 10 days')
}
