import { BLOCKED_COUNTRIES } from '../../../../server/lib/countries.js'

export const MICROS = 1_000_000
export const MIN_BUDGET_MICROS = 1 * MICROS
export const MAX_BUDGET_MICROS = 100 * MICROS
export const DEFAULT_BUDGET_MICROS = 5 * MICROS
export const MIN_LEG_MICROS = 1 * MICROS
export const MAX_LEGS = 5
export const INDEX_LEG = 'sp500'
export const INDEX_NAME = 'S&P 500 index'
// The S&P 500 leg takes at most one fifth of the budget when companies are also bought.
export const INDEX_SHARE_DENOMINATOR = 5
export { BLOCKED_COUNTRIES }

export interface Entry {
  id: string
  assetId: string | null
  name: string
  image?: string | null
  amountCents: number
  currency: string
  at: number
}

export interface Habit {
  id: string
  assetId: string | null
  name: string
  image?: string | null
  amountCents: number
  currency: string
  every: 'week' | 'month'
}

export interface PlanLeg {
  assetId: string
  micros: number
  spendCents: number
}

export interface BasketPlan {
  // The period this plan was made for. A quote refuses a plan from another period.
  week?: string
  legs: PlanLeg[]
  indexMicros: number
  unmatchedCents: number
  // Legs found unbuyable, each with the dollars first planned for it. A plan keeps the list however often it is resolved again.
  dropped?: Dropped[]
  // What each leg held before anything was dropped, so the review can say where the money went.
  planned?: Record<string, number>
}

export interface PlanInput {
  entries: readonly Entry[]
  habits: readonly Habit[]
  budgetMicros: number
  // The basket's key: the date of the Friday that opens it. See weekKey.
  week: string
  // The user's one spending currency. Amounts in any other currency are refused, never added.
  currency: string
  // Assets with no live buyable quote, or that the user never wants: their spend counts as unmatched.
  excluded?: readonly string[]
  // False when the S&P 500 token has no live buyable quote: unmatched spend is redistributed instead.
  indexRoutable?: boolean
}

const pad = (n: number) => String(n).padStart(2, '0')
const key = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

function localDate(ms: number) {
  if (!Number.isFinite(ms)) throw new RangeError('Invalid time')
  return new Date(ms)
}

// Local calendar fields, never millisecond arithmetic, so DST days of 23 or 25 hours cannot shift a period.
function daysToNextFriday(d: Date) {
  return (5 - d.getDay() + 7) % 7 || 7
}

// A period runs from local Friday 00:00 to the next Friday 00:00 and its basket opens when it closes.
// Spend made at ms belongs to the basket of the first Friday after it, so a Friday itself starts the next period.
export function weekKey(ms: number): string {
  const d = localDate(ms)
  return key(new Date(d.getFullYear(), d.getMonth(), d.getDate() + daysToNextFriday(d)))
}

// The basket that is open at ms: the one keyed by the most recent Friday on or before ms.
export function openWeek(ms: number): string {
  const d = localDate(ms)
  return key(new Date(d.getFullYear(), d.getMonth(), d.getDate() - ((d.getDay() + 2) % 7)))
}

export function isBasketOpen(ms: number, week: string): boolean {
  return openWeek(ms) === week
}

// The next Friday 00:00 local after ms: when the next basket opens.
export function basketOpensAt(ms: number): number {
  const d = localDate(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + daysToNextFriday(d)).getTime()
}

// Reason the user may not buy, or null. Unset counts as blocked: the country is stated before the first buy.
export function buyBlock(country: string | null | undefined): string | null {
  if (!country || !/^[A-Z]{2}$/.test(country)) return 'Choose your country before you buy.'
  if (BLOCKED_COUNTRIES.includes(country))
    return 'Buying is not available in your country. You can still view and sell holdings.'
  return null
}

// A week is 52/12 of a month: weights are scaled by 52 so every amount stays an exact integer.
const WEEK_SCALE = 52n
const MONTHLY_PER_WEEK = 12n

interface Bucket {
  key: string
  w: bigint
}

const byWeight = (a: Bucket, b: Bucket) => (a.w === b.w ? (a.key < b.key ? -1 : 1) : a.w > b.w ? -1 : 1)

// Largest remainder: shares sum to the budget exactly, in integer micros.
function allocate(budget: number, buckets: Bucket[]): number[] {
  const total = buckets.reduce((s, b) => s + b.w, 0n)
  const B = BigInt(budget)
  const base = buckets.map((b) => (B * b.w) / total)
  const rem = buckets.map((b) => (B * b.w) % total)
  let left = Number(B - base.reduce((s, x) => s + x, 0n))
  const order = buckets
    .map((_, i) => i)
    .sort((i, j) => (rem[i] === rem[j] ? byWeight(buckets[i], buckets[j]) : rem[i] > rem[j] ? -1 : 1))
  const out = base.map(Number)
  for (const i of order) {
    if (left <= 0) break
    out[i] += 1
    left -= 1
  }
  return out
}

// Buckets arrive heaviest first. Drop the lightest until at most maxLegs remain and every leg is at least MIN_LEG_MICROS.
function fit(budget: number, buckets: Bucket[], maxLegs: number): { buckets: Bucket[]; micros: number[] } {
  const kept = [...buckets]
  while (kept.length > 0) {
    const micros = allocate(budget, kept)
    if (kept.length <= maxLegs && micros.every((m) => m >= MIN_LEG_MICROS)) return { buckets: kept, micros }
    kept.pop()
  }
  return { buckets: [], micros: [] }
}

function checkBudget(budgetMicros: number) {
  if (!Number.isSafeInteger(budgetMicros) || budgetMicros < MIN_BUDGET_MICROS || budgetMicros > MAX_BUDGET_MICROS) {
    throw new RangeError('Weekly budget must be between $1 and $100')
  }
}

// Companies first. The index leg exists only when some spend has no company: it takes its proportional share, never more
// than a fifth of the budget and never less than one leg's minimum, so a budget under 5 dollars has none. With no company
// at all it takes everything. Five legs in total, and the legs add up to the budget exactly.
function compose(budget: number, companies: Bucket[], unmatched: bigint, indexRoutable: boolean) {
  const sorted = [...companies].sort(byWeight)
  let indexMicros = 0
  if (unmatched > 0n && indexRoutable) {
    if (!sorted.length) indexMicros = budget
    else {
      const cap = Math.floor(budget / INDEX_SHARE_DENOMINATOR)
      if (cap >= MIN_LEG_MICROS) {
        const matched = sorted.reduce((s, b) => s + b.w, 0n)
        const share = Number((BigInt(budget) * unmatched) / (matched + unmatched))
        indexMicros = Math.min(cap, Math.max(MIN_LEG_MICROS, share))
      }
    }
  }
  const fitted = fit(budget - indexMicros, sorted, MAX_LEGS - (indexMicros > 0 ? 1 : 0))
  return { buckets: fitted.buckets, micros: fitted.micros, indexMicros }
}

const cents = (w: bigint) => Number((w + WEEK_SCALE / 2n) / WEEK_SCALE)

export function planBasket({
  entries,
  habits,
  budgetMicros,
  week,
  currency,
  excluded = [],
  indexRoutable = true,
}: PlanInput): BasketPlan {
  checkBudget(budgetMicros)
  if (!currency) throw new RangeError('Choose a spending currency first')
  const skip = new Set(excluded)
  const weights = new Map<string, bigint>()
  let unmatched = 0n
  const add = (assetId: string | null, w: bigint, c: string) => {
    if (c !== currency) throw new RangeError('Spending in different currencies cannot be added together')
    if (assetId === null || assetId === INDEX_LEG || skip.has(assetId)) unmatched += w
    else weights.set(assetId, (weights.get(assetId) ?? 0n) + w)
  }
  for (const e of entries) {
    if (Number.isSafeInteger(e.amountCents) && e.amountCents > 0 && weekKey(e.at) === week)
      add(e.assetId, BigInt(e.amountCents) * WEEK_SCALE, e.currency)
  }
  for (const h of habits) {
    if (Number.isSafeInteger(h.amountCents) && h.amountCents > 0) {
      add(h.assetId, BigInt(h.amountCents) * (h.every === 'month' ? MONTHLY_PER_WEEK : WEEK_SCALE), h.currency)
    }
  }
  const c = compose(
    budgetMicros,
    [...weights].map(([k, w]) => ({ key: k, w })),
    unmatched,
    indexRoutable,
  )
  return {
    week,
    legs: c.buckets.map((b, i) => ({ assetId: b.key, micros: c.micros[i], spendCents: cents(b.w) })),
    indexMicros: c.indexMicros,
    unmatchedCents: cents(unmatched),
  }
}

// A plan minus legs that turned out not to be buyable: the same budget is re-split over what remains, and what the
// dropped legs held counts as unmatched, so the index leg may grow within its fifth.
export function dropLegs(plan: BasketPlan, assetIds: readonly string[], dropIndex = false): BasketPlan {
  const budget = plan.indexMicros + plan.legs.reduce((s, l) => s + l.micros, 0)
  if (budget === 0) return plan
  const gone = new Set(assetIds)
  const keep = plan.legs.filter((l) => !gone.has(l.assetId))
  const lost = plan.legs.filter((l) => gone.has(l.assetId))
  const lostMicros = lost.reduce((s, l) => s + l.micros, 0)
  const unmatched = BigInt(dropIndex ? 0 : plan.indexMicros) + BigInt(lostMicros)
  const c = compose(
    budget,
    keep.map((l) => ({ key: l.assetId, w: BigInt(l.micros) })),
    unmatched,
    !dropIndex,
  )
  const spend = new Map(plan.legs.map((l) => [l.assetId, l.spendCents]))
  return {
    ...(plan.week ? { week: plan.week } : {}),
    legs: c.buckets.map((b, i) => ({ assetId: b.key, micros: c.micros[i], spendCents: spend.get(b.key) ?? 0 })),
    indexMicros: c.indexMicros,
    unmatchedCents: plan.unmatchedCents + lost.reduce((s, l) => s + l.spendCents, 0),
  }
}

// "Same as last time": the legs of the previous basket re-split over this budget. Companies the user now never wants,
// and the old index leg, count as unmatched. spendCents is 0 because no spending drove these legs.
export function planAgain(
  previous: readonly { assetId: string; micros: number }[],
  {
    budgetMicros,
    never = [],
    indexRoutable = true,
    week,
  }: { budgetMicros: number; never?: readonly string[]; indexRoutable?: boolean; week?: string },
): BasketPlan {
  checkBudget(budgetMicros)
  const skip = new Set(never)
  const companies = new Map<string, bigint>()
  let unmatched = 0n
  for (const l of previous) {
    if (!Number.isSafeInteger(l.micros) || l.micros <= 0) continue
    if (l.assetId === INDEX_LEG || skip.has(l.assetId)) unmatched += BigInt(l.micros)
    else companies.set(l.assetId, (companies.get(l.assetId) ?? 0n) + BigInt(l.micros))
  }
  const c = compose(
    budgetMicros,
    [...companies].map(([k, w]) => ({ key: k, w })),
    unmatched,
    indexRoutable,
  )
  return {
    ...(week ? { week } : {}),
    legs: c.buckets.map((b, i) => ({ assetId: b.key, micros: c.micros[i], spendCents: 0 })),
    indexMicros: c.indexMicros,
    unmatchedCents: 0,
  }
}

export interface Dropped {
  assetId: string
  reason: string
  // The dollars first planned for this leg. Missing only for a leg that had none.
  micros?: number
}

export const plannedMicros = (plan: BasketPlan): Record<string, number> =>
  plan.planned ?? Object.fromEntries([...plan.legs.map((l) => [l.assetId, l.micros]), [INDEX_LEG, plan.indexMicros]])

// Where the left-out dollars went: to the S&P 500 share as far as it grew, the rest to the companies bought.
export function whereItWent(plan: BasketPlan): { toIndex: number; toCompanies: number } {
  const planned = plannedMicros(plan)
  const moved = (plan.dropped ?? []).reduce((s, d) => s + (d.micros ?? 0), 0)
  const toIndex = Math.max(0, Math.min(moved, plan.indexMicros - (planned[INDEX_LEG] ?? 0)))
  return { toIndex, toCompanies: moved - toIndex }
}

// Re-plans until every leg passes. assess answers per leg (the index leg is INDEX_LEG): null when buyable, otherwise the
// reason. A leg with no answer counts as not buyable. Each round removes at least one leg, so it ends, and a dropped
// index leg never comes back.
export async function resolvePlan(
  plan: BasketPlan,
  assess: (plan: BasketPlan) => Promise<Record<string, string | null | undefined>>,
): Promise<{ plan: BasketPlan; dropped: Dropped[] }> {
  const dropped: Dropped[] = [...(plan.dropped ?? [])]
  const planned = plannedMicros(plan)
  let indexDead = dropped.some((d) => d.assetId === INDEX_LEG)
  const done = (p: BasketPlan) => ({ plan: dropped.length ? { ...p, dropped, planned } : p, dropped })
  for (;;) {
    const ids = [...plan.legs.map((l) => l.assetId), ...(plan.indexMicros > 0 ? [INDEX_LEG] : [])]
    if (!ids.length) return done(plan)
    const verdict = await assess(plan)
    const bad = ids.filter((id) => verdict[id] !== null)
    if (!bad.length) return done(plan)
    for (const id of bad)
      dropped.push({ assetId: id, reason: verdict[id] || 'No live quote for this company right now', micros: planned[id] })
    if (bad.includes(INDEX_LEG)) indexDead = true
    plan = dropLegs(
      plan,
      bad.filter((id) => id !== INDEX_LEG),
      indexDead,
    )
  }
}
