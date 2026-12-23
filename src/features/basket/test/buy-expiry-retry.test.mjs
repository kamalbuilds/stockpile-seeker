import assert from 'node:assert/strict'
import { test } from 'node:test'

import { clock, diskOrders, legStates, proc, quote, refuses, restart, setup, sigsByAsset, until } from './harness.mjs'

const ALL = { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' }
const named = (name, n) => (c) => c.name === name && (n === undefined || c.n === n)
const leg = (id) => diskOrders()[0].legs.find((l) => l.assetId === id)
const settle = (ctx, res) => ctx.app.orders.settleOrder(res.order.id)

// aapl is sent but never reaches a block, and its blockhash runs out at height 1000. The chain is at 1000 until moveTo says otherwise.
async function buyWithLostAapl({ height = 1001, ...opts } = {}) {
  const ctx = await setup({
    ...opts,
    worldTweaks: (w) => {
      w.cfg('aapl').fate = 'drop'
      w.cfg('aapl').validFor = 0
      opts.worldTweaks?.(w)
    },
  })
  ctx.world.onCall = (c) => {
    if (c.name === 'getBlockHeight' && c.n === 1) ctx.world.height = height
  }
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await settle(ctx, res)
  ctx.world.onCall = undefined
  ctx.world.cfg('aapl').fate = 'confirm'
  ctx.world.cfg('aapl').validFor = undefined
  return { ctx, res }
}

test('a signature is expired only after the chain has moved past its limit: at the limit it stays sent, one block later and two looks it is expired', async () => {
  const atLimit = await buyWithLostAapl({ height: 1000 })
  assert.equal(leg('aapl').lastValidBlockHeight, 1000)
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'sent', tsla: 'confirmed' })
  assert.equal(leg('aapl').misses, 0)
  assert.equal(leg('aapl').error, null)
  assert.ok(atLimit.ctx.world.calls.filter(named('getSignatureStatuses')).length > 10, 'it kept looking until the poll window ended')

  await buyWithLostAapl({ height: 1001 })
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'expired', tsla: 'confirmed' })
  assert.equal(leg('aapl').misses, 2)
})

test('one look past the limit is not an expiry: a kill after the first miss leaves the leg sent with one miss', async () => {
  const ctx = await setup({
    worldTweaks: (w) => {
      w.cfg('aapl').fate = 'drop'
      w.cfg('aapl').validFor = 0
    },
  })
  ctx.world.onCall = (c) => {
    if (c.name === 'getBlockHeight' && c.n === 1) ctx.world.height = 1001
  }
  ctx.world.killOn(named('getSignatureStatuses', 4), 'before')
  ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch(() => {})
  await until(() => proc.dead, 'killed')
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'sent', tsla: 'confirmed' })
  assert.equal(leg('aapl').misses, 1)
})

test('expired leg: retry asks the wallet about that company only, signs a new transaction for it and leaves the others alone', async () => {
  const { ctx, res } = await buyWithLostAapl()
  const before = sigsByAsset(ctx.world)
  const old = leg('aapl').signature
  const done = await ctx.app.buy.retryLegs(res.order.id, ctx.wallet)
  await settle(ctx, done)
  assert.deepEqual(done.skipped, [])
  assert.deepEqual(legStates(), ALL)
  assert.deepEqual(ctx.wallet.calls.sign, [['nflx', 'aapl', 'tsla'], ['aapl']])
  const after = sigsByAsset(ctx.world)
  assert.deepEqual(after.nflx, before.nflx, 'a confirmed leg is never sent again')
  assert.deepEqual(after.tsla, before.tsla)
  assert.equal(after.aapl.length, 2)
  assert.equal(leg('aapl').attempt, 1)
  assert.deepEqual(leg('aapl').prevSignatures, [old])
  assert.notEqual(leg('aapl').signature, old)
  assert.equal(leg('nflx').attempt ?? 0, 0)
  assert.equal(ctx.world.sent.length, 4)
})

test('an expired signature that lands late is found in the chain history: the leg becomes confirmed and retry buys nothing', async () => {
  const { ctx, res } = await buyWithLostAapl()
  const old = leg('aapl').signature
  ctx.world.landed.set(old, { id: 'aapl', err: null, status: 'confirmed', slot: ctx.world.height, old: true })
  await refuses(ctx, ctx.app.buy.retryLegs(res.order.id, ctx.wallet), /Nothing to retry in this basket/)
  assert.deepEqual(legStates(), ALL)
  assert.equal(leg('aapl').signature, old)
  assert.equal(ctx.wallet.calls.sign.length, 1, 'the wallet was not asked again')
  assert.equal(sigsByAsset(ctx.world).aapl.length, 1, 'aapl was bought once')
})

test('a leg still waiting inside its window is never offered for retry', async () => {
  const { ctx, res } = await buyWithLostAapl({ height: 1000 })
  assert.equal(leg('aapl').status, 'sent')
  await refuses(ctx, ctx.app.buy.retryLegs(res.order.id, ctx.wallet), /Nothing to retry in this basket/)
  assert.equal(ctx.wallet.calls.sign.length, 1)
  assert.equal(sigsByAsset(ctx.world).aapl.length, 1)
})

test('restart between expiry and retry: the expired leg is looked at again, then retried once', async () => {
  const { ctx, res } = await buyWithLostAapl()
  await restart(ctx)
  await ctx.app.orders.resumePending()
  assert.equal(leg('aapl').status, 'expired')
  const done = await ctx.app.buy.retryLegs(res.order.id, ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.deepEqual(legStates(), ALL)
  assert.equal(sigsByAsset(ctx.world).aapl.length, 2)
  assert.equal(ctx.wallet.calls.sign.length, 2)
  assert.deepEqual(done.skipped, [])
})

test('restart after an expired leg landed late: opening the app confirms it and no retry is offered', async () => {
  const { ctx, res } = await buyWithLostAapl()
  const old = leg('aapl').signature
  ctx.world.landed.set(old, { id: 'aapl', err: null, status: 'confirmed', slot: ctx.world.height, old: true })
  await restart(ctx)
  await ctx.app.orders.resumePending()
  assert.deepEqual(legStates(), ALL)
  await refuses(ctx, ctx.app.buy.retryLegs(res.order.id, ctx.wallet), /Nothing to retry in this basket/)
})

test('retry declined in the wallet: the leg stays expired with its old signature, and a second try buys it', async () => {
  const { ctx, res } = await buyWithLostAapl()
  const old = leg('aapl').signature
  const sent = ctx.world.sent.length
  ctx.wallet.behaviour = () => 'decline'
  await refuses(ctx, ctx.app.buy.retryLegs(res.order.id, ctx.wallet), /^Nothing was signed in your wallet\.$/)
  assert.equal(leg('aapl').status, 'expired')
  assert.equal(leg('aapl').signature, old)
  assert.equal(ctx.world.sent.length, sent)
  ctx.wallet.behaviour = () => 'sign'
  const done = await ctx.app.buy.retryLegs(res.order.id, ctx.wallet)
  await settle(ctx, done)
  assert.deepEqual(legStates(), ALL)
})

test('killed after the retry was saved and before it was sent: the restart sends the retry signature, the wallet is not asked again', async () => {
  const { ctx, res } = await buyWithLostAapl()
  const old = leg('aapl').signature
  ctx.world.killOn(named('sendTransaction', 4), 'before')
  ctx.app.buy.retryLegs(res.order.id, ctx.wallet).catch(() => {})
  await until(() => proc.dead, 'killed')
  assert.equal(leg('aapl').status, 'signed')
  assert.equal(leg('aapl').attempt, 1)
  assert.deepEqual(leg('aapl').prevSignatures, [old])
  const fresh = leg('aapl').signature
  const sent = ctx.world.sent.length
  await restart(ctx)
  await ctx.app.orders.resumePending()
  assert.deepEqual(legStates(), ALL)
  assert.deepEqual(sigsByAsset(ctx.world).aapl, [old, fresh])
  assert.equal(ctx.world.sent.length, sent + 1, 'only the new signature was sent')
  assert.equal(ctx.wallet.calls.sign.length, 2)
})

test('killed while the retry approval is open: the leg stays expired and retryable', async () => {
  const { ctx, res } = await buyWithLostAapl()
  ctx.wallet.behaviour = () => 'hang'
  ctx.app.buy.retryLegs(res.order.id, ctx.wallet).catch(() => {})
  await until(() => ctx.wallet.calls.sign.length === 2, 'retry approval open')
  await restart(ctx)
  await ctx.app.orders.resumePending()
  assert.equal(leg('aapl').status, 'expired')
  ctx.wallet.behaviour = () => 'sign'
  const done = await ctx.app.buy.retryLegs(res.order.id, ctx.wallet)
  await settle(ctx, done)
  assert.deepEqual(legStates(), ALL)
})

test('retry accepts a price down to 95% of the original shares and refuses anything lower', async () => {
  const worse = await buyWithLostAapl()
  worse.ctx.world.cfg('aapl').outScale = 0.949
  await refuses(worse.ctx, worse.ctx.app.buy.retryLegs(worse.res.order.id, worse.ctx.wallet), /^No leg could be bought right now: .*price moved/)
  assert.equal(leg('aapl').status, 'expired')
  assert.equal(worse.ctx.wallet.calls.sign.length, 1)

  const edge = await buyWithLostAapl()
  edge.ctx.world.cfg('aapl').outScale = 0.95
  const done = await edge.ctx.app.buy.retryLegs(edge.res.order.id, edge.ctx.wallet)
  assert.deepEqual(done.skipped, [])
  await settle(edge.ctx, done)
  assert.deepEqual(legStates(), ALL)
})

test('retry needs USDC only for the legs it retries: exactly that much passes, a cent less is refused', async () => {
  const { ctx, res } = await buyWithLostAapl()
  assert.equal(leg('aapl').micros, 1_500_000)
  ctx.world.usdc = 1_499_999
  await refuses(ctx, ctx.app.buy.retryLegs(res.order.id, ctx.wallet), /^You need \$1\.50 USDC and have \$1\.50\.$/)
  assert.equal(ctx.wallet.calls.sign.length, 1)
  ctx.world.usdc = 1_500_000
  const done = await ctx.app.buy.retryLegs(res.order.id, ctx.wallet)
  await settle(ctx, done)
  assert.deepEqual(legStates(), ALL)
})

test('retry needs SOL only for the retried leg: fee and rent of one account', async () => {
  const { ctx, res } = await buyWithLostAapl()
  ctx.world.lamports = 5090 + 2_039_280 - 1
  await refuses(ctx, ctx.app.buy.retryLegs(res.order.id, ctx.wallet), /^You need 0\.00204 SOL/)
  ctx.world.lamports = 5090 + 2_039_280
  const done = await ctx.app.buy.retryLegs(res.order.id, ctx.wallet)
  await settle(ctx, done)
  assert.deepEqual(legStates(), ALL)
})

test('retry gates: next period, another wallet, a blocked country and a company set to never all stop it before the wallet is asked', async () => {
  const { ctx, res } = await buyWithLostAapl()
  const asked = () => ctx.wallet.calls.sign.length
  await refuses(ctx, ctx.app.buy.retryLegs(res.order.id, { ...ctx.wallet, account: { address: ctx.world.mintOf('nflx') } }), /not the one this basket was made for/)
  ctx.app.spend.setCountry('GB')
  await refuses(ctx, ctx.app.buy.retryLegs(res.order.id, ctx.wallet), /Buying is not available in your country/)
  ctx.app.spend.setCountry('IN')
  ctx.app.spend.neverBuy('aapl')
  await refuses(ctx, ctx.app.buy.retryLegs(res.order.id, ctx.wallet), /Nothing to retry in this basket/)
  ctx.app.spend.allowAgain('aapl')
  await refuses(ctx, ctx.app.buy.retryLegs('no-such-order', ctx.wallet), /Order not found/)
  clock.now = new Date(2027, 0, 1, 0, 0, 1).getTime()
  await refuses(ctx, ctx.app.buy.retryLegs(res.order.id, ctx.wallet), /This basket is over/)
  assert.equal(asked(), 1)
  assert.equal(leg('aapl').status, 'expired')
})

test('two retries at once: the second is refused while the first runs', async () => {
  const { ctx, res } = await buyWithLostAapl()
  let open
  ctx.wallet.behaviour = () => ({ wait: new Promise((r) => (open = r)) })
  const first = ctx.app.buy.retryLegs(res.order.id, ctx.wallet)
  await until(() => ctx.wallet.calls.sign.length === 2, 'first retry asks the wallet')
  await refuses(ctx, ctx.app.buy.retryLegs(res.order.id, ctx.wallet), /A purchase is already running/)
  ctx.wallet.behaviour = () => 'sign'
  open()
  const done = await first
  await settle(ctx, done)
  assert.deepEqual(legStates(), ALL)
  assert.equal(sigsByAsset(ctx.world).aapl.length, 2)
})
