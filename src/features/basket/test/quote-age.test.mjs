// A quote's age is checked at the start and again right before the wallet: waiting on the network in between must not carry an old price past its limit.
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { clock, quote, setup, SRC } from './harness.mjs'

const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const slowBlockhash = (ctx, ms) => (ctx.world.onCall = (call) => call.name === 'getLatestBlockhash' && (clock.now += ms))
const opened = (ctx) => ctx.wallet.calls.sign.length + ctx.wallet.calls.signAndSend.length

test('single buy: a quote that passes two minutes on the way to the wallet is refused', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const q = await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address)
  clock.now += 110_000
  slowBlockhash(ctx, 15_000)
  await assert.rejects(executeBuy(ctx.wallet, ctx.wallet.account.address, q), /quote is out of date/)
  assert.equal(opened(ctx), 0)
})

test('basket: a quote that passes two minutes on the way to the wallet is refused and no order is left', async () => {
  const ctx = await setup()
  const q = await quote(ctx)
  clock.now += 110_000
  slowBlockhash(ctx, 15_000)
  await assert.rejects(ctx.app.buy.buyBasket(q, ctx.wallet), /quote is out of date/)
  assert.equal(opened(ctx), 0)
  assert.equal(ctx.app.orders.getOrders().length, 0)
})

test('sale: a quote that passes 45 seconds on the way to the wallet is refused', async () => {
  const ctx = await setup({ worldTweaks: (w) => void (w.hold[w.mintOf('aapl')] = 200_000_000n) })
  const sell = await load(ctx, 'features/sell/util/sell.ts')
  const ref = { assetId: null, name: 'Apple', symbol: 'AAPLx', price: null }
  const q = await sell.quoteSale(ctx.wallet.account.address, ctx.world.mintOf('aapl'), ref, { kind: 'percent', percent: 50 }, ctx.wallet)
  clock.now += 40_000
  slowBlockhash(ctx, 10_000)
  await assert.rejects(sell.sellToken(q, ctx.wallet), { message: 'This quote is out of date. Review the sale again.' }, 'the wallet never opened, so it is not blamed')
  assert.equal(opened(ctx), 0)
})

test('a wallet that takes one transaction at a time is not asked again once the quote has aged out', async () => {
  for (const features of [['solana:signTransactions'], ['solana:signAndSendTransaction']]) {
    const ctx = await setup({ wallet: { caps: { features, max_transactions_per_request: 1 }, behaviour: () => ((clock.now += 70_000), features[0] === 'solana:signTransactions' ? 'sign' : 'send') } })
    const q = await quote(ctx)
    assert.equal(q.legs.length, 3)
    await ctx.app.buy.buyBasket(q, ctx.wallet)
    // Asked at 0 s and 70 s; at 140 s the quote is past its two minutes.
    assert.equal(opened(ctx), 2, features[0])
  }
})

test('retry: a review that passes two minutes on the way to the wallet is refused, and the same review in time is asked', async () => {
  for (const [slow, asked] of [[15_000, 0], [5_000, 1]]) {
    const ctx = await setup({ worldTweaks: (w) => void (w.cfg('aapl').fate = 'fail') })
    const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
    await ctx.app.orders.settleOrder(res.order.id)
    ctx.world.cfg('aapl').fate = 'confirm'
    const order = ctx.app.orders.getOrders()[0]
    const review = await ctx.app.buy.quoteRetry(order, ['aapl'], ctx.wallet)
    const before = opened(ctx)
    clock.now += 110_000
    slowBlockhash(ctx, slow)
    const went = ctx.app.buy.retryLegs(order.id, ctx.wallet, review)
    if (asked) await went
    else await assert.rejects(went, /review is out of date/)
    assert.equal(opened(ctx) - before, asked)
  }
})
