// node site/test.mjs : the page's split must equal the app's planBasket on 3000 random weeks.
import assert from 'node:assert/strict'
import { planBasket, weekKey } from '../src/features/basket/util/basket.ts'
import { inCents, split } from './basket.js'

let seed = 7
const rand = (n) => (seed = (seed * 48271) % 2147483647) % n
const at = Date.UTC(2027, 0, 5, 12)
const week = weekKey(at)
for (let run = 0; run < 3000; run++) {
  const spend = Array.from({ length: 1 + rand(8) }, (_, i) => ({ id: i === 0 && rand(2) ? null : 'c' + i, cents: 1 + rand(rand(3) ? 20000 : 300) }))
  const budget = (1 + rand(100)) * 1000000
  const app = planBasket({
    entries: spend.map((s, i) => ({ id: String(i), assetId: s.id, name: 'x', amountCents: s.cents, currency: 'USD', at })),
    habits: [],
    budgetMicros: budget,
    week,
    currency: 'USD',
  })
  const page = split(spend, budget)
  const micros = [...page.legs.map((l) => l.micros), page.index].filter(Boolean)
  assert.equal(inCents(micros).reduce((s, c) => s + c, 0), Math.round(micros.reduce((s, m) => s + m, 0) / 10000))
  assert.deepEqual(
    page,
    { legs: app.legs.map((l) => ({ id: l.assetId, micros: l.micros })), index: app.indexMicros },
    JSON.stringify({ spend, budget }),
  )
}
console.log('ok: 3000 weeks, page split equals app planBasket')
