import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  basketOpensAt,
  resolvePlan,
  buyBlock,
  dropLegs,
  INDEX_LEG,
  isBasketOpen,
  openWeek,
  planAgain,
  planBasket,
  weekKey,
} from './basket.ts'

const M = 1_000_000
const CUR = 'EUR'
// Wednesday 23 Dec 2026. Its spend belongs to the basket that opens Friday 25 Dec.
const WEEK = '2026-12-25'
const NOW = new Date(2026, 11, 23, 12).getTime()

function rng(seed) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const entry = (assetId, amountCents, at = NOW, currency = CUR) => ({
  id: assetId + amountCents + at,
  assetId,
  name: String(assetId),
  amountCents,
  currency,
  at,
})
const habit = (assetId, amountCents, every = 'week', currency = CUR) => ({
  id: assetId + amountCents + every,
  assetId,
  name: String(assetId),
  amountCents,
  currency,
  every,
})
const total = (p) => p.legs.reduce((s, l) => s + l.micros, 0) + p.indexMicros
const plan = (over) => planBasket({ entries: [], habits: [], budgetMicros: 5 * M, week: WEEK, currency: CUR, ...over })
const legCount = (p) => p.legs.length + (p.indexMicros > 0 ? 1 : 0)

test('legs sum to the budget exactly over 20000 random baskets, index included in the five', () => {
  const rand = rng(7)
  for (let n = 0; n < 20000; n++) {
    const budget = 1 * M + Math.floor(rand() * 99 * M) + (n % 2 ? 0 : rand() < 0.5 ? 0 : 99 * M)
    const b = Math.min(budget, 100 * M)
    const assets = Math.floor(rand() * 12)
    const entries = []
    const habits = []
    for (let i = 0; i < assets + 1; i++) {
      const id = i === assets ? null : 'a' + i
      const cents = 1 + Math.floor(rand() ** 3 * 500000)
      if (rand() < 0.5) entries.push(entry(id, cents))
      else habits.push(habit(id, cents, rand() < 0.5 ? 'week' : 'month'))
    }
    const p = plan({ entries, habits, budgetMicros: b, indexRoutable: rand() < 0.8 })
    assert.equal(total(p), legCount(p) === 0 ? 0 : b, 'sum for budget ' + b)
    assert.ok(legCount(p) <= 5, 'five legs in total')
    for (const l of p.legs) assert.ok(Number.isInteger(l.micros) && l.micros >= M)
    assert.ok(p.indexMicros === 0 || p.indexMicros >= M)
    if (p.indexMicros > 0 && p.legs.length > 0)
      assert.ok(p.indexMicros <= Math.floor(b / 5), 'index within a fifth with companies')
    assert.equal(new Set(p.legs.map((l) => l.assetId)).size, p.legs.length)
  }
})

test('each leg is within one micro of its exact proportional share when nothing is dropped', () => {
  const rand = rng(11)
  for (let n = 0; n < 5000; n++) {
    const k = 1 + Math.floor(rand() * 5)
    const cents = Array.from({ length: k }, () => 1000 + Math.floor(rand() * 90000))
    const budget = 5 * M * k + Math.floor(rand() * 40 * M)
    const p = plan({ entries: cents.map((c, i) => entry('a' + i, c)), budgetMicros: Math.min(budget, 100 * M) })
    if (p.legs.length !== k) continue
    const sum = cents.reduce((s, c) => s + c, 0)
    p.legs.forEach((l) => {
      const exact = (Math.min(budget, 100 * M) * cents[Number(l.assetId.slice(1))]) / sum
      assert.ok(Math.abs(l.micros - exact) < 1 + 1e-6, l.assetId)
    })
  }
})

test('budget edges: $1 and $100 allowed, anything else throws', () => {
  const e = [entry('a', 500)]
  assert.equal(total(plan({ entries: e, budgetMicros: 1 * M })), 1 * M)
  assert.equal(total(plan({ entries: e, budgetMicros: 100 * M })), 100 * M)
  for (const bad of [0, 1 * M - 1, 100 * M + 1, 5.5 * M + 0.5, NaN, Infinity, -5 * M]) {
    assert.throws(() => plan({ entries: e, budgetMicros: bad }), RangeError, String(bad))
  }
})

test('at most 5 legs, at least $1 each: lightest legs dropped and budget redistributed', () => {
  const seven = Array.from({ length: 7 }, (_, i) => entry('a' + i, 1000))
  const p5 = plan({ entries: seven, budgetMicros: 5 * M })
  assert.deepEqual(
    p5.legs.map((l) => l.micros),
    [M, M, M, M, M],
  )
  assert.deepEqual(
    p5.legs.map((l) => l.assetId),
    ['a0', 'a1', 'a2', 'a3', 'a4'],
  )
  const p1 = plan({ entries: seven, budgetMicros: 1 * M })
  assert.deepEqual(
    p1.legs.map((l) => [l.assetId, l.micros]),
    [['a0', M]],
  )
  const p3 = plan({ entries: [entry('big', 9000), entry('mid', 5000), entry('tiny', 10)], budgetMicros: 3 * M })
  assert.deepEqual(
    p3.legs.map((l) => l.assetId),
    ['big', 'mid'],
  )
  assert.equal(total(p3), 3 * M)
  assert.ok(p3.legs.every((l) => l.micros >= M))
})

test('six companies plus unmatched spend: the index takes one of the five legs, four companies remain', () => {
  const six = Array.from({ length: 6 }, (_, i) => entry('a' + i, 2000 - i))
  const p = plan({ entries: [...six, entry(null, 3000)], budgetMicros: 20 * M })
  assert.equal(p.legs.length, 4)
  assert.equal(p.indexMicros, 4 * M)
  assert.equal(total(p), 20 * M)
  assert.deepEqual(
    p.legs.map((l) => l.assetId),
    ['a0', 'a1', 'a2', 'a3'],
  )
})

test('ties break by asset id so the plan is stable', () => {
  const a = plan({ entries: [entry('b', 500), entry('a', 500), entry('c', 500)], budgetMicros: 2 * M })
  assert.deepEqual(
    a.legs.map((l) => [l.assetId, l.micros]),
    [
      ['a', M],
      ['b', M],
    ],
  )
})

test('no spend means no legs; the period is Friday 00:00 to the next Friday 00:00 and weekends count toward the next basket', () => {
  assert.deepEqual(plan({}), { legs: [], indexMicros: 0, unmatchedCents: 0, week: WEEK })
  const at = (d, h = 0, m = 0, s = 0) => new Date(2026, 11, d, h, m, s).getTime()
  const outside = [at(17, 23, 59, 59), at(25, 0), at(30, 12)]
  assert.deepEqual(plan({ entries: outside.map((t) => entry('a', 500, t)) }).legs, [])
  const inside = [at(18, 0), at(19, 10), at(20, 23), at(24, 23, 59, 59)]
  const p = plan({ entries: inside.map((t) => entry('a', 500, t)) })
  assert.equal(p.legs[0].spendCents, 2000)
  assert.equal(plan({ entries: [entry('a', 500, at(26, 9))], week: '2027-01-01' }).legs[0].spendCents, 500)
})

test('companies first: spend with no company gives the index leg its share, capped at a fifth, floored at one leg minimum', () => {
  const entries = [entry('a', 600), entry(null, 400)]
  const p = plan({ entries })
  assert.equal(p.indexMicros, 1 * M)
  assert.equal(p.legs[0].micros, 4 * M)
  assert.equal(p.unmatchedCents, 400)
  assert.equal(plan({ entries, budgetMicros: 10 * M }).indexMicros, 2 * M)
  assert.equal(plan({ entries, budgetMicros: 100 * M }).indexMicros, 20 * M)
  const tiny = plan({ entries: [entry('a', 9900), entry(null, 100)], budgetMicros: 10 * M })
  assert.equal(tiny.indexMicros, 1 * M)
  assert.equal(tiny.legs[0].micros, 9 * M)
})

test('a budget under $5 never gets an index leg next to companies: the unmatched spend is redistributed', () => {
  const entries = [entry('a', 600), entry(null, 400)]
  const p = plan({ entries, budgetMicros: 5 * M - 1 })
  assert.equal(p.indexMicros, 0)
  assert.equal(p.legs[0].micros, 5 * M - 1)
  assert.equal(p.unmatchedCents, 400)
  assert.equal(plan({ entries, budgetMicros: 5 * M }).indexMicros, 1 * M)
})

test('no company matched: the whole budget goes to the index leg; not routable means no leg at all', () => {
  assert.deepEqual(plan({ entries: [entry(null, 400)] }), { legs: [], indexMicros: 5 * M, unmatchedCents: 400, week: WEEK })
  assert.deepEqual(plan({ entries: [entry(null, 400)], budgetMicros: 1 * M }), {
    legs: [],
    indexMicros: 1 * M,
    unmatchedCents: 400,
    week: WEEK,
  })
  assert.deepEqual(plan({ entries: [entry(null, 400)], indexRoutable: false }), {
    legs: [],
    indexMicros: 0,
    unmatchedCents: 400,
    week: WEEK,
  })
  const without = plan({ entries: [entry('a', 600), entry(null, 400)], indexRoutable: false })
  assert.equal(without.indexMicros, 0)
  assert.equal(without.legs[0].micros, 5 * M)
})

test('excluded assets (never, or unbuyable) count as unmatched, the index id is never a company leg', () => {
  const p = plan({ entries: [entry('a', 500), entry('b', 500), entry(INDEX_LEG, 500)], excluded: ['b'] })
  assert.deepEqual(
    p.legs.map((l) => l.assetId),
    ['a'],
  )
  assert.equal(p.indexMicros, 1 * M)
  assert.equal(p.legs[0].micros, 4 * M)
  assert.equal(p.unmatchedCents, 1000)
})

test('habits: monthly counts 12/52 of its amount per period, weekly counts in full', () => {
  const p = plan({ habits: [habit('a', 1200, 'week'), habit('b', 5200, 'month')], budgetMicros: 10 * M })
  assert.deepEqual(
    p.legs.map((l) => l.micros),
    [5 * M, 5 * M],
  )
  assert.equal(p.legs[0].spendCents, 1200)
  const both = plan({ entries: [entry('a', 500)], habits: [habit('a', 500)], budgetMicros: 5 * M })
  assert.equal(both.legs[0].spendCents, 1000)
})

test('invalid amounts are ignored, never turned into money', () => {
  const p = plan({ entries: [entry('a', 0), entry('a', -5), entry('a', 1.5), entry('a', NaN), entry('b', 700)] })
  assert.deepEqual(
    p.legs.map((l) => l.assetId),
    ['b'],
  )
})

test('one currency: another currency in the plan is refused, never added, and a currency is required', () => {
  assert.throws(() => plan({ entries: [entry('a', 500), entry('b', 500, NOW, 'USD')] }), /different currencies/)
  assert.throws(() => plan({ habits: [habit('a', 500, 'week', 'USD')] }), /different currencies/)
  assert.throws(() => plan({ entries: [entry('a', 500)], currency: '' }), /currency/)
  assert.doesNotThrow(() => plan({ entries: [entry('a', 500, NOW - 30 * 86_400_000, 'USD'), entry('a', 500)] }))
})

test('dropLegs re-splits the same budget over what remains', () => {
  const base = plan({
    entries: [entry('a', 500), entry('b', 300), entry('c', 200), entry(null, 100)],
    budgetMicros: 10 * M,
  })
  assert.equal(base.indexMicros, 1 * M)
  const dropped = dropLegs(base, ['a'])
  assert.equal(total(dropped), 10 * M)
  assert.ok(!dropped.legs.some((l) => l.assetId === 'a'))
  assert.equal(dropped.indexMicros, 2 * M)
  assert.equal(dropped.unmatchedCents, base.unmatchedCents + base.legs.find((l) => l.assetId === 'a').spendCents)
  const noIndex = dropLegs(base, [], true)
  assert.equal(noIndex.indexMicros, 0)
  assert.equal(total(noIndex), 10 * M)
  const onlyIndex = dropLegs(base, ['a', 'b', 'c'])
  assert.deepEqual(onlyIndex.legs, [])
  assert.equal(onlyIndex.indexMicros, 10 * M)
  const none = dropLegs(base, ['a', 'b', 'c'], true)
  assert.deepEqual(none.legs, [])
  assert.equal(none.indexMicros, 0)
})

test('same again: the last basket re-split over this budget, never-companies and the old index leg fold into the index share', () => {
  const prev = [
    { assetId: 'a', micros: 3 * M },
    { assetId: 'b', micros: 1 * M },
    { assetId: INDEX_LEG, micros: 1 * M },
  ]
  const p = planAgain(prev, { budgetMicros: 10 * M })
  assert.deepEqual(
    p.legs.map((l) => [l.assetId, l.micros]),
    [
      ['a', 6 * M],
      ['b', 2 * M],
    ],
  )
  assert.equal(p.indexMicros, 2 * M)
  const never = planAgain(prev, { budgetMicros: 10 * M, never: ['a'] })
  assert.deepEqual(
    never.legs.map((l) => [l.assetId, l.micros]),
    [['b', 8 * M]],
  )
  assert.equal(never.indexMicros, 2 * M)
  assert.ok(!planAgain(prev, { budgetMicros: 10 * M, never: ['a', 'b'], indexRoutable: false }).legs.length)
  assert.equal(planAgain(prev, { budgetMicros: 10 * M, never: ['a', 'b'] }).indexMicros, 10 * M)
  assert.deepEqual(planAgain([], { budgetMicros: 5 * M }), { legs: [], indexMicros: 0, unmatchedCents: 0 })
  const rand = rng(3)
  for (let n = 0; n < 3000; n++) {
    const legs = Array.from({ length: Math.floor(rand() * 8) }, (_, i) => ({
      assetId: rand() < 0.2 ? INDEX_LEG : 'x' + i,
      micros: 1 + Math.floor(rand() * 20 * M),
    }))
    const b = 1 * M + Math.floor(rand() * 99 * M)
    const q = planAgain(legs, { budgetMicros: b, never: rand() < 0.5 ? ['x0', 'x1'] : [] })
    assert.equal(total(q), legCount(q) === 0 ? 0 : b)
    assert.ok(legCount(q) <= 5)
  }
})

test('buyBlock: US, GB, CA, AU, IN, NG and an unset country cannot buy, others can', () => {
  for (const c of ['US', 'GB', 'CA', 'AU', 'IN', 'NG', 'PH', 'PR']) assert.match(buyBlock(c), /not available/, c)
  for (const c of [null, undefined, '', 'us', 'USA', 'U']) assert.match(buyBlock(c), /Choose your country/, String(c))
  for (const c of ['DE', 'KE', 'BR', 'AE', 'JP']) assert.equal(buyBlock(c), null, c)
})

// Independent oracle: calendar fields from Intl in the zone, Fridays found by a day loop on UTC dates (no DST).
const ZONES = [
  'UTC',
  'Europe/Berlin',
  'America/Los_Angeles',
  'America/Sao_Paulo',
  'Asia/Kolkata',
  'Pacific/Auckland',
  'Pacific/Kiritimati',
  'Pacific/Pago_Pago',
  'Australia/Lord_Howe',
  'Africa/Casablanca',
]
const NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
function oracle(ms, zone) {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: zone,
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    weekday: 'short',
  })
  const p = Object.fromEntries(f.formatToParts(ms).map((x) => [x.type, x.value]))
  const dow = NAMES.indexOf(p.weekday)
  const at = (k) => new Date(Date.UTC(+p.year, +p.month - 1, +p.day + k)).toISOString().slice(0, 10)
  let next = 1
  while (NAMES[(dow + next) % 7] !== 'Fri') next++
  let back = 0
  while (NAMES[(dow - back + 7) % 7] !== 'Fri') back++
  return { next: at(next), open: at(-back) }
}

test('week key, open basket and Friday window match an Intl oracle in 10 zones across DST changes', () => {
  const was = process.env.TZ
  try {
    for (const zone of ZONES) {
      process.env.TZ = zone
      let checked = 0
      for (let ms = Date.UTC(2026, 0, 1); ms < Date.UTC(2027, 0, 8); ms += 30 * 60_000) {
        const want = oracle(ms, zone)
        if (
          weekKey(ms) !== want.next ||
          openWeek(ms) !== want.open ||
          !isBasketOpen(ms, want.open) ||
          isBasketOpen(ms, want.next)
        ) {
          assert.fail(
            zone +
              ' ' +
              new Date(ms).toISOString() +
              ' got ' +
              weekKey(ms) +
              '/' +
              openWeek(ms) +
              ' want ' +
              want.next +
              '/' +
              want.open,
          )
        }
        checked++
      }
      assert.ok(checked > 17000)
    }
  } finally {
    process.env.TZ = was
  }
})

test('boundaries in every zone: Thursday 23:59:59.999 is before the Friday, Friday 00:00 starts the next period', () => {
  const was = process.env.TZ
  try {
    for (const zone of ZONES) {
      process.env.TZ = zone
      const thu = new Date(2026, 11, 24, 23, 59, 59, 999).getTime()
      const fri = new Date(2026, 11, 25, 0, 0, 0, 0).getTime()
      const sun = new Date(2026, 11, 27, 23, 59, 59, 999).getTime()
      const satBefore = new Date(2026, 11, 19, 10).getTime()
      const prevFri = new Date(2026, 11, 18, 0).getTime()
      assert.equal(weekKey(thu), '2026-12-25', zone)
      assert.equal(weekKey(fri), '2027-01-01', zone)
      assert.equal(weekKey(sun), '2027-01-01', zone)
      assert.equal(weekKey(satBefore), '2026-12-25', zone)
      assert.equal(weekKey(prevFri), '2026-12-25', zone)
      assert.equal(weekKey(prevFri - 1), '2026-12-18', zone)
      assert.equal(openWeek(thu), '2026-12-18', zone)
      assert.equal(openWeek(fri), '2026-12-25', zone)
      assert.equal(openWeek(sun), '2026-12-25', zone)
      assert.equal(isBasketOpen(thu, '2026-12-18'), true, zone)
      assert.equal(isBasketOpen(thu, '2026-12-25'), false, zone)
      assert.equal(isBasketOpen(fri, '2026-12-25'), true, zone)
      assert.equal(isBasketOpen(fri, '2026-12-18'), false, zone)
      assert.equal(basketOpensAt(thu), fri, zone)
      assert.equal(basketOpensAt(fri), new Date(2027, 0, 1).getTime(), zone)
    }
  } finally {
    process.env.TZ = was
  }
})

test('the Berlin autumn Sunday of 25 hours and spring Sunday of 23 hours keep their period', () => {
  const was = process.env.TZ
  try {
    process.env.TZ = 'Europe/Berlin'
    for (const [y, m, d, next, open] of [
      [2026, 9, 25, '2026-10-30', '2026-10-23'],
      [2026, 2, 29, '2026-04-03', '2026-03-27'],
    ]) {
      let seen = 0
      for (let h = 0; h < 26; h++) {
        const ms = new Date(y, m, d, 0).getTime() + h * 3_600_000
        if (new Date(ms).getDate() !== d) continue
        assert.equal(weekKey(ms), next)
        assert.equal(openWeek(ms), open)
        seen++
      }
      assert.ok(seen === 23 || seen === 25, 'hours seen ' + seen)
    }
  } finally {
    process.env.TZ = was
  }
})

test('non-finite time is rejected', () => {
  for (const f of [weekKey, openWeek, basketOpensAt, (x) => isBasketOpen(x, '2026-12-25')])
    assert.throws(() => f(NaN), RangeError)
})

function lcg(seed) {
  let a = seed
  return () => (a = (Math.imul(a, 1664525) + 1013904223) >>> 0) / 4294967296
}

test('resolvePlan drops what the quotes refuse, keeps the budget exact, and never brings a dropped index back', async () => {
  const rand = lcg(7)
  let rounds = 0
  let withIndex = 0
  let droppedAny = 0
  for (let run = 0; run < 3000; run++) {
    const n = 1 + Math.floor(rand() * 7)
    const entries = Array.from({ length: n }, (_, i) => ({
      id: 'e' + i,
      assetId: rand() < 0.15 ? null : 'c' + i,
      name: 'C' + i,
      amountCents: 100 + Math.floor(rand() * 9000),
      currency: CUR,
      at: NOW,
    }))
    const budget = (1 + Math.floor(rand() * 100)) * 1_000_000
    const plan = planBasket({ entries, habits: [], budgetMicros: budget, week: WEEK, currency: CUR })
    const bad = new Map()
    const assessed = []
    const out = await resolvePlan(plan, async (p) => {
      rounds++
      const ids = [...p.legs.map((l) => l.assetId), ...(p.indexMicros ? [INDEX_LEG] : [])]
      const v = {}
      for (const id of ids) {
        if (!bad.has(id)) bad.set(id, rand() < 0.3 ? 'No route at this size' : null)
        v[id] = bad.get(id)
      }
      assessed.push({ p, v })
      return v
    })
    const total = out.plan.indexMicros + out.plan.legs.reduce((s, l) => s + l.micros, 0)
    if (out.plan.legs.length || out.plan.indexMicros) {
      assert.equal(total, budget, 'budget kept exact')
      for (const l of out.plan.legs) assert.equal(bad.get(l.assetId), null)
      if (out.plan.indexMicros) assert.equal(bad.get(INDEX_LEG) ?? null, null)
      assert.ok(out.plan.legs.length + (out.plan.indexMicros ? 1 : 0) <= 5)
      for (const l of out.plan.legs) assert.ok(l.micros >= 1_000_000)
    }
    for (const d of out.dropped) {
      assert.ok(!out.plan.legs.some((l) => l.assetId === d.assetId))
      assert.equal(d.reason, 'No route at this size')
    }
    if (bad.get(INDEX_LEG)) assert.equal(out.plan.indexMicros, 0, 'dropped index stays dropped')
    if (out.plan.indexMicros) withIndex++
    if (out.dropped.length) droppedAny++
  }
  assert.ok(rounds > 3000 && withIndex > 100 && droppedAny > 300, [rounds, withIndex, droppedAny].join(' '))
})

test('resolvePlan treats a missing answer as not buyable and an empty plan as done', async () => {
  const plan = planBasket({
    entries: [{ id: 'e', assetId: 'a', name: 'A', amountCents: 500, currency: CUR, at: NOW }],
    habits: [],
    budgetMicros: 5_000_000,
    week: WEEK,
    currency: CUR,
  })
  const r = await resolvePlan(plan, async () => ({}))
  assert.deepEqual(r.plan.legs, [])
  assert.equal(r.plan.indexMicros, 0)
  assert.equal(r.dropped[0].assetId, 'a')
  let called = 0
  const none = await resolvePlan(r.plan, async () => (called++, {}))
  assert.equal(called, 0)
  // What was dropped stays on the plan: a second resolve does not forget it.
  assert.deepEqual(none.dropped, r.dropped)
})

test('resolvePlan: all companies refused with spend left over moves the whole budget to the index, then none if that is refused too', async () => {
  const plan = planBasket({
    entries: [
      { id: 'e', assetId: 'a', name: 'A', amountCents: 500, currency: CUR, at: NOW },
      { id: 'f', assetId: null, name: 'X', amountCents: 500, currency: CUR, at: NOW },
    ],
    habits: [],
    budgetMicros: 10_000_000,
    week: WEEK,
    currency: CUR,
  })
  assert.equal(plan.indexMicros, 2_000_000)
  const r = await resolvePlan(plan, async (p) =>
    Object.fromEntries([...p.legs.map((l) => [l.assetId, 'closed']), ...(p.indexMicros ? [[INDEX_LEG, null]] : [])]),
  )
  assert.equal(r.plan.indexMicros, 10_000_000)
  assert.deepEqual(r.plan.legs, [])
  const r2 = await resolvePlan(plan, async (p) =>
    Object.fromEntries([...p.legs.map((l) => [l.assetId, 'closed']), [INDEX_LEG, 'no route']]),
  )
  assert.deepEqual([r2.plan.legs.length, r2.plan.indexMicros, r2.dropped.length], [0, 0, 2])
})

test('setup notice claim: a habit too small for the budget is dropped and its share goes to the other companies, never to the index', () => {
  const habit = (assetId, amountCents, every) => ({ id: assetId, assetId, name: assetId, amountCents, currency: CUR, every })
  const plan = planBasket({
    budgetMicros: 5 * M,
    currency: CUR,
    entries: [],
    habits: [habit('starbucks', 900, 'week'), habit('amazon', 1800, 'week'), habit('netflix', 1400, 'month')],
    week: WEEK,
  })
  assert.deepEqual(plan.legs.map((l) => l.assetId).sort(), ['amazon', 'starbucks'])
  assert.equal(plan.indexMicros, 0)
  assert.equal(plan.legs.reduce((s, l) => s + l.micros, 0), 5 * M)
})
