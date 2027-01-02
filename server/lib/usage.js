// What the usage endpoint accepts, and the funnel read back from what it stored. A record is only a pathname: usage/<random install id>/<event>[.<basket week>].
export const EVENTS = ['first_scan', 'basket_reviewed', 'basket_bought', 'share_tapped', 'link_opened']
export const PREFIX = 'usage/'
const ID = /^[0-9a-f]{32}$/
const DATE = /^\d{4}-\d{2}-\d{2}$/
const FIRST_WEEK = '2026-12-04'
const DAY_MS = 86_400_000

export const addDays = (date, days) => new Date(Date.parse(date + 'T00:00:00Z') + days * DAY_MS).toISOString().slice(0, 10)

// Everything one install has stored sits under this, and nothing of any other: the id is whole and closed by a slash.
export function installPrefix(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const { id, ...rest } = body
  return !Object.keys(rest).length && typeof id === 'string' && ID.test(id) ? `${PREFIX}${id}/` : null
}

// Returns the pathname to store, or null. Any field beyond id, event and week is refused, so nothing else can be recorded by mistake.
export function recordPath(body, today) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const { id, event, week, ...rest } = body
  if (Object.keys(rest).length || typeof id !== 'string' || !ID.test(id) || !EVENTS.includes(event)) return null
  if (event !== 'basket_bought') return week === undefined ? `${PREFIX}${id}/${event}` : null
  if (typeof week !== 'string' || !DATE.test(week) || Number.isNaN(Date.parse(week))) return null
  // A basket week is the Friday that opens it. A phone east of UTC can be one day ahead of the server.
  if (new Date(week + 'T00:00:00Z').getUTCDay() !== 5 || addDays(week, 0) !== week) return null
  if (week < FIRST_WEEK || week > addDays(today, 1)) return null
  return `${PREFIX}${id}/${event}.${week}`
}

// shortcut: counts live in one warm function instance, so the real ceiling is higher under load. Add a Vercel firewall rate rule on /api/event if it is abused.
export function limiter({ perKey = 20, total = 200, windowMs = 60_000 } = {}) {
  let start = 0
  let all = 0
  const seen = new Map()
  return (key, now) => {
    if (now - start >= windowMs) {
      start = now
      all = 0
      seen.clear()
    }
    const n = (seen.get(key) ?? 0) + 1
    if (n > perKey) return false
    seen.set(key, n)
    return ++all <= total
  }
}

// Only people who said yes are ever recorded, and switching off deletes them, so none of this is a count of installs.
// The second and third Friday are the basket weeks 7 and 14 days after the first one bought. A Friday counts towards a rate only once its basket has closed, a week after it opens.
export function funnel(pathnames, today) {
  const installs = new Map()
  for (const path of pathnames) {
    const m = /^usage\/([0-9a-f]{32})\/([a-z_]+)(?:\.(\d{4}-\d{2}-\d{2}))?$/.exec(path)
    if (!m || !EVENTS.includes(m[2])) continue
    const install = installs.get(m[1]) ?? { events: new Set(), weeks: new Set() }
    install.events.add(m[2])
    if (m[3]) install.weeks.add(m[3])
    installs.set(m[1], install)
  }
  const all = [...installs.values()]
  const did = (event) => all.filter((i) => i.events.has(event)).length
  const buyers = all.filter((i) => i.weeks.size)
  const repeat = (offset) => {
    let bought = 0
    let eligible = 0
    let open = 0
    for (const i of buyers) {
      const week = addDays([...i.weeks].sort()[0], offset)
      if (addDays(week, 7) > today) {
        open++
        continue
      }
      eligible++
      if (i.weeks.has(week)) bought++
    }
    return { bought, eligible, open, rate: eligible ? bought / eligible : null }
  }
  return {
    agreed: installs.size,
    firstScan: did('first_scan'),
    basketReviewed: did('basket_reviewed'),
    basketBought: buyers.length,
    secondFriday: repeat(7),
    thirdFriday: repeat(14),
    shareTapped: did('share_tapped'),
    linkOpened: did('link_opened'),
  }
}
