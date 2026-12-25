// "Friday Dec 25, 2026" from a week key like 2026-12-25. The weekday is written once.
export function fridayLabel(week: string) {
  const [y, m, d] = week.split('-').map(Number)
  return 'Friday ' + new Date(y, m - 1, d).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}
