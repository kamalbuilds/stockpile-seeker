const pad = (n: number) => String(n).padStart(2, '0')
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`

// Gregorian Easter (anonymous algorithm), month 1-12.
function easter(y: number): [number, number] {
  const a = y % 19
  const b = Math.floor(y / 100)
  const c = y % 100
  const d = Math.floor(b / 4)
  const e = b % 4
  const f = Math.floor((b + 8) / 25)
  const g = Math.floor((b - f + 1) / 3)
  const h = (19 * a + b - d - g + 15) % 30
  const i = Math.floor(c / 4)
  const k = c % 4
  const l = (32 + 2 * e + 2 * i - h - k) % 7
  const m = Math.floor((a + 11 * h + 22 * l) / 451)
  const month = Math.floor((h + l - 7 * m + 114) / 31)
  return [month, ((h + l - 7 * m + 114) % 31) + 1]
}

// The nth (1-based) given weekday of a month, or the last one when n is -1. Weekday 0 is Sunday.
function nthWeekday(y: number, m: number, weekday: number, n: number): number {
  if (n > 0) return 1 + ((weekday - new Date(y, m - 1, 1).getDay() + 7) % 7) + (n - 1) * 7
  const last = new Date(y, m, 0)
  return last.getDate() - ((last.getDay() - weekday + 7) % 7)
}

// A fixed-date holiday on a weekend is observed on the nearest weekday. NYSE does not observe a Saturday 1 January on the Friday before.
function observed(y: number, m: number, d: number): string | null {
  const day = new Date(y, m - 1, d).getDay()
  if (day === 6) return m === 1 ? null : iso(y, m, d - 1)
  if (day === 0) return iso(y, m, d + 1)
  return iso(y, m, d)
}

export function nyseHolidays(y: number): Set<string> {
  const [em, ed] = easter(y)
  const good = new Date(y, em - 1, ed - 2)
  const out = [
    observed(y, 1, 1),
    iso(y, 1, nthWeekday(y, 1, 1, 3)),
    iso(y, 2, nthWeekday(y, 2, 1, 3)),
    iso(good.getFullYear(), good.getMonth() + 1, good.getDate()),
    iso(y, 5, nthWeekday(y, 5, 1, -1)),
    y >= 2022 ? observed(y, 6, 19) : null,
    observed(y, 7, 4),
    iso(y, 9, nthWeekday(y, 9, 1, 1)),
    iso(y, 11, nthWeekday(y, 11, 4, 4)),
    observed(y, 12, 25),
  ]
  return new Set(out.filter((x): x is string => x !== null))
}

// The calendar day in New York, where the exchange keeps its calendar.
function newYorkDay(ms: number): { date: string; weekday: number } {
  const parts = new Intl.DateTimeFormat('en-US', { day: 'numeric', month: 'numeric', timeZone: 'America/New_York', weekday: 'short', year: 'numeric' }).formatToParts(new Date(ms))
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? ''
  return { date: iso(Number(get('year')), Number(get('month')), Number(get('day'))), weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(get('weekday')) }
}

// True on weekends and NYSE holidays. A closed market means the stock prices behind a tokenized share may differ from its token price.
export function marketClosed(ms: number): boolean {
  const { date, weekday } = newYorkDay(ms)
  return weekday === 0 || weekday === 6 || nyseHolidays(Number(date.slice(0, 4))).has(date)
}
