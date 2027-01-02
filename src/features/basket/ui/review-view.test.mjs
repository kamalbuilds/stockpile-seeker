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
  const view = leftOutView({ dropped: q.dropped, finalPlan: q.plan, input: { budgetMicros: s.budgetMicros, currency: s.currency, entries: s.entries, habits: s.habits, excluded: [], week: ctx.app.basket.openWeek(Date.now()) }, nameOf: (id) => id, plan, again: false, last: [] })
  assert.deepEqual(view.rows.map((r) => [r.assetId, r.micros > 0]), [['nflx', true]])
  assert.match(view.lines[0], /^Where that money goes: \$[\d.]+/)
  // The screen has one quote call, and it goes through planToQuote.
  assert.deepEqual(screen.match(/quoteBasket\([^\n]*/g), ['quoteBasket(planToQuote(preview.data, plan), account.address, wallet, setChecking)'])
  assert.match(screen, /leftOut\.rows\.map\(/)
  assert.match(screen, /leftOut\.lines\.map\(/)
  assert.match(screen, /dropped: quoted \? quoted\.dropped : \(preview\.data\?\.dropped \?\? \[\]\),/)
  assert.match(screen, /\n    again,\n    last,\n/)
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
const view = (over) => leftOutView({ dropped: [], finalPlan: over.plan, input, nameOf: (id) => id.toUpperCase(), again: true, ...over })

test('same as last time: a company the smaller budget squeezes out is named', () => {
  const plan = { legs: [leg('c'), leg('d'), leg('e')], indexMicros: 0, unmatchedCents: 0 }
  const last = ['a', 'b', 'c', 'd', 'e'].map((assetId) => ({ assetId }))
  const { lines } = view({ last, plan })
  assert.equal(lines.length, 3)
  assert.match(lines[0], /^A: its part of a \$3 basket is under the \$1/)
  assert.match(lines[1], /^B: /)
  assert.match(lines[2], /split over what is bought/)
  // The same plan made from spending, not from the last basket, names nothing it did not drop.
  assert.deepEqual(view({ again: false, last, plan }).lines, [])
})

test('same as last time: an index share the smaller budget loses is named too', () => {
  const plan = { legs: [leg('a')], indexMicros: 0, unmatchedCents: 0 }
  const { lines } = view({ last: [{ assetId: 'a' }, { assetId: 'sp500' }], plan })
  assert.match(lines[0], /^S&P 500 index: a basket under \$5 has no S&P 500 part/)
})

test('when nothing can be bought the screen says so once and claims nothing else', () => {
  const plan = { legs: [leg('a')], indexMicros: 0, unmatchedCents: 0 }
  const nothing = { legs: [], indexMicros: 0, unmatchedCents: 0, dropped: [{ assetId: 'a', reason: 'No route', micros: M }], planned: { a: M, sp500: 0 } }
  const { lines } = view({ dropped: nothing.dropped, finalPlan: nothing, last: [{ assetId: 'a' }, { assetId: 'b' }], plan })
  assert.equal(lines[0], 'Nothing is bought, so nothing is spent.')
  assert.ok(lines.every((l) => !/split over|Where that money/.test(l)), lines.join(' '))
})
