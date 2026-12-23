// The brands most people pay for, with a first amount in US dollars and how often it repeats.
export const EVERYDAY: { id: string; usd: number; every: 'week' | 'month' }[] = [
  { every: 'week', id: 'amazon', usd: 20 },
  { every: 'week', id: 'walmart', usd: 40 },
  { every: 'week', id: 'mcdonald-s', usd: 10 },
  { every: 'week', id: 'starbucks', usd: 10 },
  { every: 'month', id: 'netflix', usd: 15 },
  { every: 'month', id: 'spotify', usd: 12 },
  { every: 'month', id: 'alphabet-class-a', usd: 14 },
  { every: 'month', id: 'apple', usd: 10 },
  { every: 'week', id: 'uber', usd: 15 },
  { every: 'week', id: 'costco', usd: 40 },
  { every: 'week', id: 'coca-cola', usd: 5 },
  { every: 'month', id: 'nike', usd: 30 },
  { every: 'month', id: 'disney', usd: 14 },
  { every: 'month', id: 'microsoft', usd: 10 },
  { every: 'week', id: 'pepsico', usd: 5 },
  { every: 'week', id: 'target', usd: 25 },
  { every: 'month', id: 'home-depot', usd: 30 },
  { every: 'week', id: 'procter-gamble', usd: 10 },
]

const LATE = ['nvidia', 'tesla']

// Everyday brands first in their list order, then everything else in catalog order, Nvidia and Tesla last.
export function everydayFirst<C extends { id: string }>(companies: readonly C[]): C[] {
  const rank = (id: string) => {
    const i = EVERYDAY.findIndex((e) => e.id === id)
    return i >= 0 ? i : LATE.includes(id) ? 1001 + LATE.indexOf(id) : 1000
  }
  return companies.map((c, i) => ({ c, i })).sort((a, b) => rank(a.c.id) - rank(b.c.id) || a.i - b.i).map((x) => x.c)
}

// shortcut: rough units per US dollar, only to suggest a first amount the person can change; refresh when a currency drifts far.
const PER_USD: Record<string, number> = {
  AED: 3.67, ARS: 1000, AUD: 1.5, BDT: 120, BRL: 5.5, CAD: 1.36, CHF: 0.88, CNY: 7.2, CZK: 23, DKK: 6.9, EGP: 49,
  EUR: 0.92, GBP: 0.78, HKD: 7.8, HUF: 360, IDR: 16000, ILS: 3.7, INR: 84, JPY: 150, KES: 129, KRW: 1380, MXN: 18,
  MYR: 4.5, NGN: 1500, NOK: 10.8, NZD: 1.65, PHP: 57, PKR: 280, PLN: 4, RUB: 90, SAR: 3.75, SEK: 10.5, SGD: 1.35,
  THB: 35, TRY: 40, USD: 1, VND: 25000, ZAR: 18,
}

// Hundredths of the currency for a dollar amount: two significant figures, at least one whole unit.
export function suggestedCents(usd: number, currency: string): number {
  const major = Math.max(1, usd * (PER_USD[currency] ?? 1))
  const step = 10 ** Math.max(0, Math.floor(Math.log10(major)) - 1)
  return Math.max(1, Math.round(major / step)) * step * 100
}
