// The app's split rule (src/features/basket/util/basket.ts) for one week in micro-USDC. test.mjs holds the two equal.
const MIN_LEG = 1000000
const MAX_LEGS = 5

function allocate(budget, buckets) {
  const total = buckets.reduce((s, b) => s + b.w, 0n)
  const B = BigInt(budget)
  const rem = buckets.map((b) => (B * b.w) % total)
  const out = buckets.map((b) => Number((B * b.w) / total))
  let left = budget - out.reduce((s, x) => s + x, 0)
  const order = buckets
    .map((_, i) => i)
    .sort((i, j) => (rem[i] === rem[j] ? byWeight(buckets[i], buckets[j]) : rem[i] > rem[j] ? -1 : 1))
  for (const i of order) {
    if (left <= 0) break
    out[i] += 1
    left -= 1
  }
  return out
}

const byWeight = (a, b) => (a.w === b.w ? (a.key < b.key ? -1 : 1) : a.w > b.w ? -1 : 1)

// spend: [{ id, cents }], id null when no listed company matches.
export function split(spend, budget) {
  const companies = spend
    .filter((s) => s.id !== null && s.cents > 0)
    .map((s) => ({ key: s.id, w: BigInt(s.cents) }))
    .sort(byWeight)
  const unmatched = spend.reduce((s, x) => (x.id === null ? s + BigInt(x.cents) : s), 0n)
  let index = 0
  if (unmatched > 0n) {
    if (!companies.length) index = budget
    else {
      const cap = Math.floor(budget / 5)
      if (cap >= MIN_LEG) {
        const matched = companies.reduce((s, b) => s + b.w, 0n)
        const share = Number((BigInt(budget) * unmatched) / (matched + unmatched))
        index = Math.min(cap, Math.max(MIN_LEG, share))
      }
    }
  }
  const rest = budget - index
  const kept = [...companies]
  while (kept.length) {
    const micros = allocate(rest, kept)
    if (kept.length <= MAX_LEGS - (index > 0 ? 1 : 0) && micros.every((m) => m >= MIN_LEG))
      return { legs: kept.map((b, i) => ({ id: b.key, micros: micros[i] })), index }
    kept.pop()
  }
  return { legs: [], index }
}

// Leg amounts in cents for display, rounded so the lines add up to the total shown.
export function inCents(micros) {
  const cents = micros.map((m) => Math.floor(m / 10000))
  let left = Math.round(micros.reduce((s, m) => s + m, 0) / 10000) - cents.reduce((s, c) => s + c, 0)
  const order = micros.map((_, i) => i).sort((i, j) => (micros[j] % 10000) - (micros[i] % 10000))
  for (const i of order) if (left-- > 0) cents[i] += 1
  return cents
}
