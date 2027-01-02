import assert from 'node:assert/strict'
import { test } from 'node:test'

import { planOf, setup } from '../test/harness.mjs'
const { leftOutLines } = await import('../ui/left-out.ts')

const sum = (legs) => legs.reduce((s, l) => s + l.micros, 0)

// What the basket screen does: price a preview, drop what cannot be bought, then hand the trimmed plan to the review.
test('a company left out at the preview is still listed in the review, with its dollars and where they went', async () => {
  const ctx = await setup({ habits: [['nflx', 200], ['aapl', 400], ['tsla', 400]], budget: 25_000_000 })
  const { resolvePlan, whereItWent, INDEX_LEG } = ctx.app.basket
  const planned = planOf(ctx.app)
  const nflx = planned.legs.find((l) => l.assetId === 'nflx')
  ctx.world.shelf.nflx = { ...ctx.world.shelf.nflx, buyable: false, reason: 'Price impact 1.98% is over 1%' }
  const preview = await resolvePlan(planned, async (p) =>
    Object.fromEntries([...p.legs.map((l) => [l.assetId, l.assetId === 'nflx' ? 'Price impact 1.98% is over 1%' : null]), [INDEX_LEG, null]]),
  )
  assert.equal(preview.plan.legs.some((l) => l.assetId === 'nflx'), false)

  const q = await ctx.app.buy.quoteBasket(preview.plan, ctx.wallet.account.address, ctx.wallet)
  assert.deepEqual(q.dropped.map((d) => [d.assetId, d.micros, d.reason]), [['nflx', nflx.micros, 'Price impact 1.98% is over 1%']])
  // Every planned dollar is a buy or a listed left-out amount that went somewhere named.
  const total = sum(planned.legs) + planned.indexMicros
  assert.equal(sum(q.legs), total)
  const went = whereItWent(q.plan)
  assert.equal(went.toIndex + went.toCompanies, nflx.micros)
  const kept = planned.legs.filter((l) => l.assetId !== 'nflx')
  assert.equal(sum(q.plan.legs), sum(kept) + went.toCompanies)
  assert.equal(q.plan.indexMicros, planned.indexMicros + went.toIndex)
})

test('spending recorded this week that is too small for a stock is named as left out', async () => {
  const ctx = await setup({ habits: [['aapl', 5000], ['tsla', 3000]], budget: 5_000_000 })
  const spend = ctx.app.spend.getSpend()
  const week = ctx.app.basket.openWeek(Date.now())
  const at = new Date(2026, 11, 22, 12).getTime()
  const input = { budgetMicros: 5_000_000, currency: 'USD', week, habits: spend.habits, excluded: [], entries: [{ id: 'e', assetId: 'nflx', name: 'nflx', amountCents: 10, currency: 'USD', at }] }
  assert.equal(ctx.app.basket.weekKey(at), week)
  const plan = ctx.app.basket.planBasket(input)
  assert.equal(plan.legs.some((l) => l.assetId === 'nflx'), false)
  assert.match(leftOutLines(input, plan, (id) => id).join('\n'), /^nflx: its share of a \$5 basket is under the \$1/)
})
