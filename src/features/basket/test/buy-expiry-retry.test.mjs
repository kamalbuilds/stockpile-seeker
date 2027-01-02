import assert from 'node:assert/strict'
import { test } from 'node:test'

import { clock, diskOrders, legStates, proc, quote, refuses, restart, setup, sigOfTx, sigsByAsset, until, retry } from './harness.mjs'

const ALL = { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' }
const named = (name, n) => (c) => c.name === name && (n === undefined || c.n === n)
const leg = (id) => diskOrders()[0].legs.find((l) => l.assetId === id)
const settle = (ctx, res) => ctx.app.orders.settleOrder(res.order.id)

// aapl is sent but never reaches a block. The node hands out a blockhash that runs out at height 1000 just before the wallet opens, and the chain
// stays at 1000 through the send and moves to `height` at the first look of the poll loop (the second height read: the first is the late-signature check).
async function buyWithLostAapl({ height = 1001, lost = ['aapl'], ...opts } = {}) {
  const ctx = await setup({
    ...opts,
    worldTweaks: (w) => {
      for (const id of lost) w.cfg(id).fate = 'drop'
      w.freshValidFor = 0
      opts.worldTweaks?.(w)
    },
  })
  ctx.world.onCall = (c) => {
    if (c.name === 'getEpochInfo' && c.n === 1) ctx.world.height = height
  }
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await settle(ctx, res)
  ctx.world.onCall = undefined
  for (const id of lost) ctx.world.cfg(id).fate = 'confirm'
  ctx.world.freshValidFor = undefined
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
      w.freshValidFor = 0
    },
  })
  ctx.world.onCall = (c) => {
    if (c.name === 'getEpochInfo' && c.n === 1) ctx.world.height = 1001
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
  const done = await retry(ctx, res.order.id, ctx.wallet)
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
  assert.equal(ctx.world.sent.filter((s) => s.accepted).length, 4, 'the node took four transactions: three bought, one retry; resends of the old one past its limit were refused')
})

test('an expired signature that lands late is found in the chain history: the leg becomes confirmed and retry buys nothing', async () => {
  const { ctx, res } = await buyWithLostAapl()
  const old = leg('aapl').signature
  ctx.world.landed.set(old, { id: 'aapl', err: null, status: 'confirmed', slot: ctx.world.height, old: true })
  await refuses(ctx, retry(ctx, res.order.id, ctx.wallet), /Nothing to retry in this basket/)
  assert.deepEqual(legStates(), ALL)
  assert.equal(leg('aapl').signature, old)
  assert.equal(ctx.wallet.calls.sign.length, 1, 'the wallet was not asked again')
  assert.equal(sigsByAsset(ctx.world).aapl.length, 1, 'aapl was bought once')
})

test('a leg still waiting inside its window is never offered for retry', async () => {
  const { ctx, res } = await buyWithLostAapl({ height: 1000 })
  assert.equal(leg('aapl').status, 'sent')
  await refuses(ctx, retry(ctx, res.order.id, ctx.wallet), /Nothing to retry in this basket/)
  assert.equal(ctx.wallet.calls.sign.length, 1)
  assert.equal(sigsByAsset(ctx.world).aapl.length, 1)
})

test('restart between expiry and retry: the expired leg is looked at again, then retried once', async () => {
  const { ctx, res } = await buyWithLostAapl()
  await restart(ctx)
  await ctx.app.orders.resumePending()
  assert.equal(leg('aapl').status, 'expired')
  const done = await retry(ctx, res.order.id, ctx.wallet)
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
  await refuses(ctx, retry(ctx, res.order.id, ctx.wallet), /Nothing to retry in this basket/)
})

test('retry declined in the wallet: the leg stays expired with its old signature, and a second try buys it', async () => {
  const { ctx, res } = await buyWithLostAapl()
  const old = leg('aapl').signature
  const sent = ctx.world.sent.length
  ctx.wallet.behaviour = () => 'decline'
  await refuses(ctx, retry(ctx, res.order.id, ctx.wallet), /^Nothing was signed in your wallet\.$/)
  assert.equal(leg('aapl').status, 'expired')
  assert.equal(leg('aapl').signature, old)
  assert.equal(ctx.world.sent.length, sent)
  ctx.wallet.behaviour = () => 'sign'
  const done = await retry(ctx, res.order.id, ctx.wallet)
  await settle(ctx, done)
  assert.deepEqual(legStates(), ALL)
})

test('killed after the retry was saved and before it was sent: the restart sends the retry signature, the wallet is not asked again', async () => {
  const { ctx, res } = await buyWithLostAapl()
  const old = leg('aapl').signature
  ctx.world.killOn((c) => c.name === 'sendTransaction' && ctx.world.assetOfTx(c.params[0]) === 'aapl' && sigOfTx(c.params[0]) !== old, 'before')
  retry(ctx, res.order.id, ctx.wallet).catch(() => {})
  await until(() => proc.dead, 'killed')
  assert.equal(leg('aapl').status, 'signed')
  assert.equal(leg('aapl').attempt, 1)
  assert.deepEqual(leg('aapl').prevSignatures, [old])
  const fresh = leg('aapl').signature
  const sent = ctx.world.sent.length
  await restart(ctx)
  await ctx.app.orders.resumePending()
  assert.deepEqual(legStates(), ALL)
  assert.deepEqual([...new Set(ctx.world.sent.slice(sent).map((s) => s.sig))], [fresh], 'only the new signature was sent after the restart')
  assert.deepEqual([...new Set(sigsByAsset(ctx.world).aapl)].sort(), [old, fresh].sort())
  assert.equal(ctx.wallet.calls.sign.length, 2)
})

test('killed while the retry approval is open: the leg stays expired and retryable', async () => {
  const { ctx, res } = await buyWithLostAapl()
  ctx.wallet.behaviour = () => 'hang'
  retry(ctx, res.order.id, ctx.wallet).catch(() => {})
  await until(() => ctx.wallet.calls.sign.length === 2, 'retry approval open')
  await restart(ctx)
  await ctx.app.orders.resumePending()
  assert.equal(leg('aapl').status, 'expired')
  ctx.wallet.behaviour = () => 'sign'
  const done = await retry(ctx, res.order.id, ctx.wallet)
  await settle(ctx, done)
  assert.deepEqual(legStates(), ALL)
})

for (const scale of [0.949, 0.943, 0.8])
  test('retry review shows today\'s price at ' + scale + ' of the shares first signed for, and buying from that review works', async () => {
    const { ctx, res } = await buyWithLostAapl()
    const was = BigInt(leg('aapl').outAmount)
    ctx.world.shelf.aapl.reference = Math.ceil(100 / scale)
    ctx.world.cfg('aapl').outScale = scale
    const order = ctx.app.orders.getOrders().find((o) => o.id === res.order.id)
    const reviewed = await ctx.app.buy.quoteRetry(order, ['aapl'], ctx.wallet)
    assert.ok(BigInt(reviewed.legs[0].outAmount) < was, 'the review shows fewer shares than the first attempt')
    assert.deepEqual(reviewed.dropped, [])
    const done = await ctx.app.buy.retryLegs(res.order.id, ctx.wallet, reviewed)
    assert.deepEqual(done.skipped, [])
    await settle(ctx, done)
    assert.deepEqual(legStates(), ALL)
  })

test('retry needs USDC only for the legs it retries: exactly that much passes, a cent less is refused', async () => {
  const { ctx, res } = await buyWithLostAapl()
  assert.equal(leg('aapl').micros, 1_500_000)
  ctx.world.usdc = 1_499_999
  await refuses(ctx, retry(ctx, res.order.id, ctx.wallet), /^No leg could be bought right now: Not enough USDC: this needs 1\.5 USDC and your wallet holds 1\.499999 USDC\./)
  assert.equal(ctx.wallet.calls.sign.length, 1)
  ctx.world.usdc = 1_500_000
  const done = await retry(ctx, res.order.id, ctx.wallet)
  await settle(ctx, done)
  assert.deepEqual(legStates(), ALL)
})

test('retry needs SOL only for the retried leg: fee and rent of one account', async () => {
  const { ctx, res } = await buyWithLostAapl()
  ctx.world.lamports = 5090 + 2_039_280 - 1
  await refuses(ctx, retry(ctx, res.order.id, ctx.wallet), /^No leg could be bought right now: Not enough SOL for the network fee and new accounts: this needs 0\.00204437 SOL and your wallet holds 0\.002044369 SOL\.$/)
  assert.equal(ctx.wallet.calls.sign.length, 1)
  ctx.world.lamports = 5090 + 2_039_280
  const done = await retry(ctx, res.order.id, ctx.wallet)
  await settle(ctx, done)
  assert.deepEqual(legStates(), ALL)
})

test('retry needs USDC for the sum of the legs it retries: each leg alone is affordable, together a micro short is refused before the wallet is asked', async () => {
  const { ctx, res } = await buyWithLostAapl({ lost: ['aapl', 'tsla'] })
  const need = leg('aapl').micros + leg('tsla').micros
  ctx.world.usdc = need - 1
  await refuses(ctx, retry(ctx, res.order.id, ctx.wallet), /^You need \$[\d.,]+ USDC and have/)
  assert.equal(ctx.wallet.calls.sign.length, 1)
  ctx.world.usdc = need
  const done = await retry(ctx, res.order.id, ctx.wallet)
  await settle(ctx, done)
  assert.deepEqual(legStates(), ALL)
})

test('retry needs SOL for the sum of the legs it retries: one lamport short for two accounts is refused before the wallet is asked', async () => {
  const { ctx, res } = await buyWithLostAapl({ lost: ['aapl', 'tsla'] })
  const need = 2 * (5090 + 2_039_280)
  ctx.world.lamports = need - 1
  await refuses(ctx, retry(ctx, res.order.id, ctx.wallet), /^You need [\d.]+ SOL for network fees and account rent and have/)
  assert.equal(ctx.wallet.calls.sign.length, 1)
  ctx.world.lamports = need
  const done = await retry(ctx, res.order.id, ctx.wallet)
  await settle(ctx, done)
  assert.deepEqual(legStates(), ALL)
})

test('retry gates: next period, another wallet, a blocked country and a company set to never all stop it before the wallet is asked', async () => {
  const { ctx, res } = await buyWithLostAapl()
  const asked = () => ctx.wallet.calls.sign.length
  await refuses(ctx, retry(ctx, res.order.id, { ...ctx.wallet, account: { address: ctx.world.mintOf('nflx') } }), /not the one this basket was made for/)
  ctx.app.spend.setCountry('GB')
  await refuses(ctx, retry(ctx, res.order.id, ctx.wallet), /Buying is not available in your country/)
  ctx.app.spend.setCountry('AE')
  ctx.app.spend.neverBuy('aapl')
  await refuses(ctx, retry(ctx, res.order.id, ctx.wallet), /Nothing to retry in this basket/)
  ctx.app.spend.allowAgain('aapl')
  await refuses(ctx, retry(ctx, 'no-such-order', ctx.wallet), /Order not found/)
  clock.now = new Date(2027, 0, 1, 0, 0, 1).getTime()
  await refuses(ctx, retry(ctx, res.order.id, ctx.wallet), /This basket is over/)
  assert.equal(asked(), 1)
  assert.equal(leg('aapl').status, 'expired')
})

test('two retries at once: the second is refused while the first runs', async () => {
  const { ctx, res } = await buyWithLostAapl()
  let open
  ctx.wallet.behaviour = () => ({ wait: new Promise((r) => (open = r)) })
  const first = retry(ctx, res.order.id, ctx.wallet)
  await until(() => ctx.wallet.calls.sign.length === 2, 'first retry asks the wallet')
  await refuses(ctx, retry(ctx, res.order.id, ctx.wallet), /A purchase is already running/)
  ctx.wallet.behaviour = () => 'sign'
  open()
  const done = await first
  await settle(ctx, done)
  assert.deepEqual(legStates(), ALL)
  assert.equal(sigsByAsset(ctx.world).aapl.length, 2)
})

test('retry is asked about again right before the wallet: a refused connection signs nothing', async () => {
  const { ctx, res } = await buyWithLostAapl()
  const review = await ctx.app.buy.quoteRetry(ctx.app.orders.getOrders()[0], ['aapl'], ctx.wallet)
  const real = globalThis.fetch
  globalThis.fetch = async (input, init) =>
    String(input).includes('/api/country') ? new Response(JSON.stringify({ error: 'blocked' }), { status: 451 }) : real(input, init)
  await assert.rejects(ctx.app.buy.retryLegs(res.order.id, ctx.wallet, review), /Buying is not available in your country/)
  assert.equal(ctx.wallet.calls.sign.length, 1)
})

test('a retry review that ages past two minutes while the network is slow never reaches the wallet', async () => {
  const { ctx, res } = await buyWithLostAapl()
  const review = await ctx.app.buy.quoteRetry(ctx.app.orders.getOrders()[0], ['aapl'], ctx.wallet)
  clock.now += 110_000
  ctx.world.onCall = (call) => call.name === 'getLatestBlockhash' && (clock.now += 15_000)
  await assert.rejects(ctx.app.buy.retryLegs(res.order.id, ctx.wallet, review), /review is out of date/)
  assert.equal(ctx.wallet.calls.sign.length, 1)
})
