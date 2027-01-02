import assert from 'node:assert/strict'
import { test } from 'node:test'

import { clock, diskOrders, legStates, quote, refuses, setup, signedRoute } from './harness.mjs'

const ALL = { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' }
const leg = (id) => diskOrders()[0].legs.find((l) => l.assetId === id)

// The listed companies are sent but never reach a block, and the blockhash runs out: their legs are expired and can be bought again.
async function expired(lost = ['aapl']) {
  const ctx = await setup({
    worldTweaks: (w) => {
      for (const id of lost) w.cfg(id).fate = 'drop'
      w.freshValidFor = 0
    },
  })
  ctx.world.onCall = (c) => {
    if (c.name === 'getEpochInfo' && c.n === 1) ctx.world.height = 1001
  }
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  ctx.world.onCall = undefined
  for (const id of lost) ctx.world.cfg(id).fate = 'confirm'
  ctx.world.freshValidFor = undefined
  const order = () => ctx.app.orders.getOrders().find((o) => o.id === res.order.id)
  const review = (ids = lost) => ctx.app.buy.quoteRetry(order(), ids, ctx.wallet)
  const buy = (quoted) => ctx.app.buy.retryLegs(res.order.id, ctx.wallet, quoted)
  const signs = () => ctx.wallet.calls.sign.length
  return { ctx, id: res.order.id, review, buy, signs }
}

test('retry review: it carries the legs, shares, fee, rent, cost, approvals and time of a basket quote, and opens no wallet', async () => {
  const { ctx, id, review, signs } = await expired()
  const before = signs()
  const q = await review()
  assert.equal(signs(), before)
  assert.equal(q.orderId, id)
  assert.equal(q.owner, ctx.wallet.account.address)
  assert.equal(q.at, Date.now())
  assert.deepEqual(q.legs.map((l) => l.assetId), ['aapl'])
  assert.equal(q.legs[0].micros, 1_500_000)
  assert.ok(q.legs[0].shares > 0 && Number(q.legs[0].outAmount) > 0)
  assert.equal(q.legs[0].feeLamports, 5090)
  assert.equal(q.legs[0].rentLamports, 2_039_280)
  assert.equal(q.budgetMicros, 1_500_000)
  assert.equal(q.approvals, 1)
  assert.ok(q.cost && q.balances && q.mode)
  await refuses(ctx, ctx.app.buy.quoteRetry(ctx.app.orders.getOrders()[0], [], ctx.wallet), /Nothing to retry in this basket/)
  assert.equal(signs(), before)
})

test('retry review: no review, a review of another basket or a made-up one never opens the wallet; the real review buys', async () => {
  const { ctx, id, review, buy, signs } = await expired()
  const before = signs()
  const q = await review()
  for (const bad of [undefined, null, {}, { ...q, orderId: 'another-order' }])
    await refuses(ctx, buy(bad), /^Review this retry first\. Nothing was bought\.$/)
  await refuses(ctx, ctx.app.buy.retryLegs(id, ctx.wallet), /^Review this retry first\. Nothing was bought\.$/)
  assert.equal(signs(), before)
  await ctx.app.orders.settleOrder((await buy(q)).order.id)
  assert.deepEqual(legStates(), ALL)
  assert.equal(signs(), before + 1)
})

test('retry review: a review 120 seconds old buys, 121 seconds old is refused with the wallet closed', async () => {
  const { ctx, review, buy, signs } = await expired()
  const before = signs()
  const old = await review()
  clock.now += 121_000
  await refuses(ctx, buy(old), /^This review is out of date\. Review the retry again\.$/)
  assert.equal(signs(), before)
  const edge = await review()
  clock.now += 120_000
  await ctx.app.orders.settleOrder((await buy(edge)).order.id)
  assert.deepEqual(legStates(), ALL)
})

test('retry review: a retry that pays exactly the least it showed is bought, under it is refused with the wallet closed', async () => {
  const { ctx, review, buy, signs } = await expired()
  const before = signs()
  const q = await review()
  assert.equal(BigInt(q.legs[0].minOut), (BigInt(q.legs[0].outAmount) * 99n) / 100n)
  ctx.world.cfg('aapl').priceNow = 0.9899
  await refuses(ctx, buy(q), /^No leg could be bought right now: .*would fail on chain right now.* Review the retry again\.$/)
  assert.equal(signs(), before)
  assert.equal(leg('aapl').status, 'expired')
  ctx.world.cfg('aapl').priceNow = 0.99
  await ctx.app.orders.settleOrder((await buy(q)).order.id)
  assert.deepEqual(legStates(), ALL)
  const ix = signedRoute(leg('aapl').tx)
  assert.equal((ix.out * (10_000n - ix.slip)) / 10_000n, BigInt(q.legs[0].minOut), 'the least that was shown is the least that was signed')
})

test('retry review: fees plus rent a fifth above the review are bought, one lamport more is refused with the wallet closed', async () => {
  const { ctx, review, buy, signs } = await expired()
  const before = signs()
  const q = await review()
  const approved = q.legs[0].feeLamports + q.legs[0].rentLamports
  assert.equal(approved % 5, 0)
  ctx.world.rent = q.legs[0].rentLamports + (approved / 5) + 1
  await assert.rejects(buy(q), (e) => ctx.app.buy.isFeeRise(e) && /Review it again\.$/.test(e.message))
  assert.equal(signs(), before)
  ctx.world.rent = q.legs[0].rentLamports + approved / 5
  await ctx.app.orders.settleOrder((await buy(q)).order.id)
  assert.deepEqual(legStates(), ALL)
})

test('retry review: a leg that was not in the review is not bought, and the legs that were are', async () => {
  const { ctx, review, buy } = await expired(['aapl', 'tsla'])
  const q = await review(['aapl'])
  assert.deepEqual(q.legs.map((l) => l.assetId), ['aapl'])
  const done = await buy(q)
  assert.deepEqual(done.skipped, [])
  await ctx.app.orders.settleOrder(done.order.id)
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed', tsla: 'expired' })
})
