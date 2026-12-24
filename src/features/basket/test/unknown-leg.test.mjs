// Ruling 5.7 against the real buy and order modules: a leg the wallet never answered for is unknown, never failed. The wallet history adopts it; nothing found
// releases it only after ten minutes, a clean history read and the user saying their wallet shows no purchase.
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'

import { clock, diskOrders, legStates, quote, restart, setup, SRC, until } from './harness.mjs'

const SIGN_AND_SEND = { max_transactions_per_request: 10, features: ['solana:signAndSendTransaction'] }
const UNKNOWN = { nflx: 'sent', aapl: 'sent', tsla: 'sent' }
const vclock = { now: () => clock.now, sleep: async () => {} }
const legOf = (id) => diskOrders()[0].legs.find((l) => l.assetId === id)

// A sign-and-send wallet that never answers, an app that is killed while it waits, and a restart: three legs saved with no signature.
async function unknownBasket() {
  const ctx = await setup({ wallet: { caps: SIGN_AND_SEND, behaviour: () => 'hang' } })
  ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch(() => {})
  await until(() => ctx.wallet.calls.signAndSend.length === 1, 'wallet open')
  await restart(ctx)
  const order = await import(pathToFileURL(path.join(SRC, 'features/basket/util/order.ts')).href + '?gen=' + ctx.app.gen)
  const id = diskOrders()[0].id
  const started = legOf('aapl').startedAt
  const resolve = (assetId, confirmed) => order.resolveUnknown(ctx.app.orders.orderStore, ctx.app.orders.chain, id, assetId, confirmed, vclock)
  return { ctx, id, started, resolve, after: order.RELEASE_AFTER_MS }
}

test('unknown leg: one millisecond short of ten minutes it keeps waiting even when the user confirms, and the app sends nothing', async () => {
  const u = await unknownBasket()
  assert.ok(Number.isInteger(u.started), 'the attempt time is on disk')
  clock.now = u.started + u.after - 1
  assert.equal(await u.resolve('aapl', true), 'waiting')
  assert.deepEqual(legStates(), UNKNOWN)
  assert.equal(u.ctx.world.sent.length, 0)
})

test('unknown leg: after ten minutes with a clean empty history it still needs the user to say their wallet shows no purchase', async () => {
  const u = await unknownBasket()
  clock.now = u.started + u.after
  assert.equal(await u.resolve('aapl', false), 'needs-confirmation')
  assert.deepEqual(legStates(), UNKNOWN)
  assert.equal(legOf('aapl').error, null)
})

test('unknown leg: a history that cannot be read keeps the lock after ten minutes and a confirmation', async () => {
  const u = await unknownBasket()
  clock.now = u.started + u.after * 3
  u.ctx.world.rpcDown = new Set(['getSignaturesForAddress'])
  await assert.rejects(() => u.resolve('aapl', true), /Could not check the network/)
  assert.deepEqual(legStates(), UNKNOWN)
  assert.equal(legOf('aapl').signature, '')
})

test('unknown leg: ten minutes, a clean empty history and the confirmation release it, and the company is then bought exactly once', async () => {
  const u = await unknownBasket()
  clock.now = u.started + u.after
  assert.equal(await u.resolve('aapl', true), 'released')
  assert.deepEqual(legStates(), { nflx: 'sent', aapl: 'failed', tsla: 'sent' })
  assert.match(legOf('aapl').error, /Released/)
  assert.equal(u.ctx.world.sent.length, 0, 'releasing sends nothing')
  u.ctx.wallet.behaviour = () => 'sign'
  const done = await u.ctx.app.buy.retryLegs(u.id, u.ctx.wallet)
  await u.ctx.app.orders.settleOrder(done.order.id)
  assert.deepEqual(legStates(), { nflx: 'sent', aapl: 'confirmed', tsla: 'sent' }, 'the two legs nobody released stay unknown')
  assert.deepEqual(u.ctx.world.sentAssets(), ['aapl'])
})

test('unknown leg: a purchase found in the wallet history is adopted at any time without the user, and then confirms', async () => {
  const u = await unknownBasket()
  u.ctx.world.landed.set('lateAapl', { id: 'aapl', err: null, status: 'confirmed', slot: u.ctx.world.height })
  assert.equal(await u.resolve('aapl', false), 'adopted')
  assert.equal(legOf('aapl').signature, 'lateAapl')
  await u.ctx.app.orders.settleOrder(u.id)
  assert.deepEqual(legStates(), { nflx: 'sent', aapl: 'confirmed', tsla: 'sent' })
  assert.equal(u.ctx.world.sent.length, 0)
})

test('BUG: late arrival after release: when the purchase shows up after the user released the leg, the retry adopts it and buys nothing a second time', async () => {
  const u = await unknownBasket()
  u.ctx.world.historyHidden = true
  clock.now = u.started + u.after
  assert.equal(await u.resolve('aapl', true), 'released')
  u.ctx.world.historyHidden = false
  u.ctx.world.landed.set('lateAapl', { id: 'aapl', err: null, status: 'confirmed', slot: u.ctx.world.height })
  u.ctx.wallet.behaviour = () => 'sign'
  await u.ctx.app.buy.retryLegs(u.id, u.ctx.wallet).catch(() => {})
  assert.equal(u.ctx.wallet.calls.signAndSend.length, 1, 'the wallet was not asked to buy it again')
  assert.deepEqual(u.ctx.world.sentAssets(), [])
})
