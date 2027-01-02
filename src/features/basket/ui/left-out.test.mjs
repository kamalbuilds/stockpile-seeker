import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

await import('../test/harness.mjs')
const { leftOutLines, leftOutView } = await import('./left-out.ts')
const { INDEX_LEG, planBasket, weekKey } = await import('../util/basket.ts')

const M = 1_000_000
const NOW = new Date(2026, 11, 23, 12).getTime()
const habit = (assetId, amountCents, every = 'week') => ({ id: assetId, assetId, name: assetId, amountCents, currency: 'EUR', every })
const input = (habits, budgetMicros) => ({ budgetMicros, currency: 'EUR', entries: [], habits, week: weekKey(NOW) })
const run = (habits, dollars) => {
  const i = input(habits, dollars * M)
  const plan = planBasket(i)
  return { plan, lines: leftOutLines(i, plan, (id) => id.toUpperCase()) }
}

test('left out: at 10 dollars a company that fits the count but not the dollar is left out for its dollar share', () => {
  const { plan, lines } = run([habit('a', 5000), habit('b', 3000), habit('c', 1900), habit('d', 10)], 10)
  assert.deepEqual(plan.legs.map((l) => l.assetId), ['a', 'b', 'c'])
  assert.equal(lines.length, 1)
  assert.match(lines[0], /^D: its part of a \$10 basket is under the \$1 a stock needs/)
})

test('left out: a sixth company is left out by the count of five, not by its dollar share', () => {
  const { plan, lines } = run([habit('a', 3000), habit('b', 2500), habit('c', 2000), habit('d', 1500), habit('e', 1000), habit('f', 1000)], 10)
  assert.equal(plan.legs.length, 5)
  assert.equal(lines.length, 1)
  assert.match(lines[0], /^F: you spend more on 5 other companies, and a basket buys at most 5 stocks/)
})

test('left out: the index share is one of the five, and the line says so', () => {
  const { plan, lines } = run([habit('a', 3000), habit('b', 2500), habit('c', 2000), habit('d', 1500), habit('e', 1000), habit(null, 1500)], 10)
  assert.ok(plan.indexMicros > 0)
  assert.equal(plan.legs.length, 4)
  assert.deepEqual(lines.length, 1)
  assert.match(lines[0], /^E: you spend more on 4 other companies, and a basket buys at most 5 stocks, with the S&P 500 token counting as one\./)
})

test('left out: nothing is left out when every company is bought', () => {
  assert.deepEqual(run([habit('a', 3000), habit('b', 3000)], 10).lines, [])
})

test('left out: no line says the S&P 500 has no part when the basket that is bought is the S&P 500', () => {
  const none = { legs: [], indexMicros: 0 }
  const view = leftOutView({
    again: true,
    dropped: [],
    finalPlan: { legs: [], indexMicros: 5_000_000 },
    input: { budgetMicros: 5_000_000, currency: 'USD', entries: [], habits: [], week: '2027-01-01' },
    last: [{ assetId: INDEX_LEG }],
    nameOf: (id) => id,
    plan: none,
  })
  assert.deepEqual(view.lines.filter((l) => /no S&P 500 part/.test(l)), [])
})

test('left out: squeezed lines open the section even with no dropped row, and the screen goes by that', () => {
  const view = leftOutView({
    again: true,
    dropped: [],
    finalPlan: { legs: [], indexMicros: 0 },
    input: { budgetMicros: 5_000_000, currency: 'USD', entries: [], habits: [], week: '2027-01-01' },
    last: [{ assetId: 'apple' }],
    nameOf: (id) => id,
    plan: { legs: [], indexMicros: 0 },
  })
  assert.deepEqual([view.rows.length, view.lines.length > 0, view.show], [0, true, true])
  const screen = fs.readFileSync(new URL('./open-basket.tsx', import.meta.url), 'utf8')
  assert.match(screen, /\{leftOut\.show \? \([\s\S]*\{leftOut\.lines\.map\(/)
})
