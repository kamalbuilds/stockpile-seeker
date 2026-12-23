import { MICROS, weekKey, type Entry, type Habit } from '@/features/basket/util/basket'

export const usdc = (micros: number) => '$' + (micros / MICROS).toFixed(2)

// The user's own spending currency. Cents here are hundredths of that currency, whatever it is.
export function spendMoney(cents: number, currency: string) {
  try {
    return new Intl.NumberFormat(undefined, { currency, style: 'currency', maximumFractionDigits: cents % 100 === 0 ? 0 : 2 }).format(cents / 100)
  } catch {
    return `${currency} ${(cents / 100).toFixed(2)}`
  }
}

export function toCents(text: string): number | null {
  const n = Number(text.trim().replace(',', '.'))
  return Number.isFinite(n) && n > 0 && n < 10_000_000 ? Math.round(n * 100) : null
}

export function dayLabel(ms: number) {
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', weekday: 'long' })
}

export function shortDate(ms: number) {
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })
}

// "because you spent $42 at Costco". Built only from what this basket's spending really holds.
export function reasonFor(assetId: string | null, entries: readonly Entry[], habits: readonly Habit[], week: string, currency: string) {
  const mine = (id: string | null) => id === assetId
  const parts = new Map<string, number>()
  for (const e of entries) if (mine(e.assetId) && weekKey(e.at) === week) parts.set(e.name, (parts.get(e.name) ?? 0) + e.amountCents)
  const lines = [...parts].map(([name, c]) => `you spent ${spendMoney(c, currency)} at ${name}`)
  for (const h of habits) {
    if (mine(h.assetId)) lines.push(`you pay ${spendMoney(h.amountCents, currency)} a ${h.every} for ${h.name}`)
  }
  return lines.length ? 'because ' + lines.join(' and ') : null
}
