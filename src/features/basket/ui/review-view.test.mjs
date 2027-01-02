// What the review screen derives from a preview and a quote, and the one call site that has to use it.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

import { planOf, setup } from '../test/harness.mjs'
const { leftOutView, planToQuote } = await import('./left-out.ts')

const screen = fs.readFileSync(new URL('./open-basket.tsx', import.meta.url), 'utf8')
const M = 1_000_000

// The preview drops what the service says cannot be bought, as the screen does.
const previewWithout = async (ctx, plan, ...gone) => {
  const { resolvePlan, INDEX_LEG } = ctx.app.basket
  return resolvePlan(plan, async (p) => Object.fromEntries([...p.legs.map((l) => [l.assetId, gone.includes(l.assetId) ? 'No route' : null]), [INDEX_LEG, null]]))
}

test('the review quotes the preview plan, so what the preview left out is still listed', async () => {
  const ctx = await setup({ habits: [['nflx', 200], ['aapl', 400], ['tsla', 400]], budget: 25 * M })
  const plan = planOf(ctx.app)
  const preview = await previewWithout(ctx, plan, 'nflx')
  assert.equal(planToQuote(preview, plan), preview.plan)
  assert.equal(planToQuote(undefined, plan), plan)
  const q = await ctx.app.buy.quoteBasket(planToQuote(preview, plan), ctx.wallet.account.address, ctx.wallet)
  const s = ctx.app.spend.getSpend()
  const view = leftOutView({ dropped: q.dropped, finalPlan: q.plan, input: { budgetMicros: s.budgetMicros, currency: s.currency, entries: s.entries, habits: s.habits, excluded: [], week: ctx.app.basket.openWeek(Date.now()) }, nameOf: (id) => id, plan, previous: null })
  assert.deepEqual(view.rows.map((r) => [r.assetId, r.micros > 0]), [['nflx', true]])
  assert.match(view.where, /^Where that money goes: \$[\d.]+/)
  // The screen has one quote call, and it goes through planToQuote.
  assert.deepEqual(screen.match(/quoteBasket\([^\n]*/g), ['quoteBasket(planToQuote(preview.data, plan), account.address, wallet)'])
  assert.match(screen, /leftOut\.rows\.map\(/)
  assert.match(screen, /dropped: quoted \? quoted\.dropped : \(preview\.data\?\.dropped \?\? \[\]\),/)
})

test('a company dropped at the preview and a never-buy company are both listed', async () => {
  const ctx = await setup({ habits: [['nflx', 200], ['aapl', 400], ['tsla', 400]], budget: 25 * M })
  const plan = planOf(ctx.app)
  const preview = await previewWithout(ctx, plan, 'nflx')
  ctx.app.spend.neverBuy('tsla')
  const q = await ctx.app.buy.quoteBasket(preview.plan, ctx.wallet.account.address, ctx.wallet)
  assert.deepEqual(q.dropped.map((d) => [d.assetId, d.micros > 0]).sort(), [['nflx', true], ['tsla', true]])
})

const input = { budgetMicros: 3 * M, currency: 'USD', entries: [], habits: [], excluded: [], week: '2026-12-25' }
const leg = (assetId) => ({ assetId, micros: M, spendCents: 0 })

test('same as last time: a company the smaller budget squeezes out is named', () => {
  const plan = { legs: [leg('c'), leg('d'), leg('e')], indexMicros: 0, unmatchedCents: 0 }
  const view = leftOutView({ dropped: [], finalPlan: plan, input, nameOf: (id) => id.toUpperCase(), plan, previous: ['a', 'b', 'c', 'd', 'e'].map((assetId) => ({ assetId })) })
  assert.equal(view.squeezed.length, 2)
  assert.match(view.squeezed[0], /^A: its share of a \$3 basket is under the \$1/)
  assert.match(view.squeezed[1], /^B: /)
})

test('when nothing can be bought the screen does not claim the money went anywhere', () => {
  const plan = { legs: [leg('a')], indexMicros: 0, unmatchedCents: 0 }
  const nothing = { legs: [], indexMicros: 0, unmatchedCents: 0, dropped: [{ assetId: 'a', reason: 'No route', micros: M }], planned: { a: M, sp500: 0 } }
  const view = leftOutView({ dropped: nothing.dropped, finalPlan: nothing, input, nameOf: (id) => id, plan, previous: null })
  assert.equal(view.where, 'Nothing is bought, so nothing is spent.')
})
