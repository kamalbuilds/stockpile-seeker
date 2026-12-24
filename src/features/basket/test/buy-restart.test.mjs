import assert from 'node:assert/strict'
import { test } from 'node:test'

import { diskOrders, legStates, proc, quote, refuses, restart, setup, sigsByAsset, until } from './harness.mjs'

const ALL = { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' }
const SIGN_AND_SEND = { max_transactions_per_request: 10, features: ['solana:signAndSendTransaction'] }
const named = (name, n) => (c) => c.name === name && (n === undefined || c.n === n)

// Starts a buy and leaves it running: a kill makes it hang for ever, like a process that is gone.
async function startBuy(ctx) {
  const q = await quote(ctx)
  const buy = ctx.app.buy.buyBasket(q, ctx.wallet)
  buy.catch(() => {})
  return { buy }
}
const sigsOnDisk = () => Object.fromEntries(diskOrders()[0].legs.map((l) => [l.assetId, l.signature]))
const callsOf = (ctx, name) => ctx.world.calls.filter((c) => c.name === name)
const firstSigs = (ctx) => Object.fromEntries(Object.entries(sigsByAsset(ctx.world)).map(([k, v]) => [k, v.length === 1 ? v[0] : v]))

test('killed while the wallet asks for approval: every leg is on the order as not sent, nothing is sent, and Retry buys the basket', async () => {
  const ctx = await setup({ wallet: { behaviour: () => 'hang' } })
  await startBuy(ctx)
  await until(() => ctx.wallet.calls.sign.length === 1, 'wallet asked')
  await restart(ctx)
  assert.deepEqual(legStates(), { nflx: 'failed', aapl: 'failed', tsla: 'failed' })
  assert.ok(diskOrders()[0].legs.every((l) => l.error === 'Not sent to your wallet yet' && !l.signature))
  assert.equal(ctx.world.sent.length, 0)
  await ctx.app.orders.resumePending()
  assert.equal(callsOf(ctx, 'sendTransaction').length, 0)
  await refuses(ctx, quote(ctx), /already bought or in progress/)
  ctx.wallet.behaviour = () => 'sign'
  const res = await ctx.app.buy.retryLegs(diskOrders()[0].id, ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.deepEqual(legStates(), ALL)
  assert.equal(diskOrders().length, 1, 'one order for the period')
})

test('killed before the first send: the legs are on disk as signed, and the restart sends the very same signatures without asking the wallet again', async () => {
  const ctx = await setup()
  ctx.world.killOn(named('sendTransaction'), 'before')
  await startBuy(ctx)
  await until(() => proc.dead, 'killed')
  assert.deepEqual(legStates(), { nflx: 'signed', aapl: 'signed', tsla: 'signed' })
  assert.equal(ctx.world.sent.length, 0)
  const onDisk = sigsOnDisk()
  const built = ctx.world.swapCount
  assert.ok(Object.values(onDisk).every((s) => s.length > 40))

  await restart(ctx)
  await ctx.app.orders.resumePending()
  assert.deepEqual(legStates(), ALL)
  assert.deepEqual(firstSigs(ctx), onDisk)
  assert.equal(ctx.world.sent.length, 3, 'each signed transaction was sent exactly once')
  assert.equal(ctx.wallet.calls.sign.length, 1, 'the wallet was not asked again')
  assert.equal(ctx.world.swapCount, built, 'the restart built no new swap')
})

test('killed just after a send reached the network: the restart sends the same signature again and nothing is bought twice', async () => {
  const ctx = await setup()
  ctx.world.killOn(named('sendTransaction', 1), 'after')
  await startBuy(ctx)
  await until(() => proc.dead, 'killed')
  assert.ok(ctx.world.landed.size >= 1, 'the first transaction really went out')
  assert.ok(Object.values(legStates()).every((s) => s === 'signed'), 'the app never learned that it was sent')
  const onDisk = sigsOnDisk()
  const built = ctx.world.swapCount

  await restart(ctx)
  await ctx.app.orders.resumePending()
  assert.deepEqual(legStates(), ALL)
  assert.equal(ctx.world.landed.size, 3)
  assert.deepEqual(firstSigs(ctx), onDisk, 'one signature per company, before and after the restart')
  assert.equal(ctx.world.swapCount, built)
  assert.equal(ctx.wallet.calls.sign.length, 1)
})

test('killed before the first status check: the legs are sent, and the restart only watches them, it does not send again', async () => {
  const ctx = await setup()
  ctx.world.killOn(named('getSignatureStatuses', 1), 'before')
  await startBuy(ctx)
  await until(() => proc.dead, 'killed')
  assert.deepEqual(legStates(), { nflx: 'sent', aapl: 'sent', tsla: 'sent' })
  assert.equal(callsOf(ctx, 'sendTransaction').length, 3)

  await restart(ctx)
  await ctx.app.orders.resumePending()
  assert.deepEqual(legStates(), ALL)
  assert.equal(callsOf(ctx, 'sendTransaction').length, 3, 'no second send')
  assert.equal(ctx.world.sent.length, 3)
})

test('killed after part of the basket confirmed: the confirmed legs are never looked at or sent again', async () => {
  const ctx = await setup({
    worldTweaks: (w) => {
      w.cfg('aapl').fate = 'processed'
    },
  })
  ctx.world.killOn(named('getSignatureStatuses', 4), 'before')
  await startBuy(ctx)
  await until(() => proc.dead, 'killed')
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'sent', tsla: 'confirmed' })
  const aapl = sigsOnDisk().aapl
  for (const l of ctx.world.landed.values()) if (l.id === 'aapl') l.status = 'confirmed'

  await restart(ctx)
  const mark = ctx.world.calls.length
  await ctx.app.orders.resumePending()
  assert.deepEqual(legStates(), ALL)
  const after = ctx.world.calls.slice(mark)
  assert.deepEqual(after.filter(named('getSignatureStatuses')).map((c) => c.params[0]), [[aapl]], 'only the open leg was checked')
  assert.equal(after.filter(named('sendTransaction')).length, 0)
})

test('killed after everything confirmed: opening the app again asks the network nothing and a new quote is refused', async () => {
  const ctx = await setup()
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  const before = JSON.stringify(diskOrders())
  await restart(ctx)
  const mark = ctx.world.calls.length
  await ctx.app.orders.resumePending()
  assert.equal(ctx.world.calls.length, mark)
  assert.equal(JSON.stringify(diskOrders()), before)
  await refuses(ctx, quote(ctx), /already bought or in progress/)
  await refuses(ctx, ctx.app.buy.retryLegs(res.order.id, ctx.wallet), /Nothing to retry in this basket/)
})

test('killed twice in a row while resuming: the second restart still ends with one signature per company', async () => {
  const ctx = await setup()
  ctx.world.killOn(named('sendTransaction'), 'before')
  await startBuy(ctx)
  await until(() => proc.dead, 'first kill')
  const onDisk = sigsOnDisk()
  await restart(ctx)
  ctx.world.killOn(named('getSignatureStatuses', 1), 'before')
  ctx.app.orders.resumePending().catch(() => {})
  await until(() => proc.dead, 'second kill')
  assert.deepEqual(legStates(), { nflx: 'sent', aapl: 'sent', tsla: 'sent' })
  await restart(ctx)
  await ctx.app.orders.resumePending()
  assert.deepEqual(legStates(), ALL)
  assert.deepEqual(sigsOnDisk(), onDisk)
  assert.equal(ctx.world.sent.length, 3)
})

const TWO_PER_REQUEST = {
  caps: { max_transactions_per_request: 2, features: ['solana:signTransactions'] },
  behaviour: (_t, { request }) => (request === 2 ? 'hang' : 'sign'),
}

async function killedAtSecondApproval() {
  const ctx = await setup({ wallet: TWO_PER_REQUEST })
  await startBuy(ctx)
  await until(() => ctx.wallet.calls.sign.length === 2, 'second approval open')
  await restart(ctx)
  await ctx.app.orders.resumePending()
  ctx.wallet.behaviour = () => 'sign'
  return ctx
}

test('killed while the second approval is open: the first approval is already saved, sent and bought, and the restart never sends it again', async () => {
  const ctx = await killedAtSecondApproval()
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed', tsla: 'failed' })
  assert.equal(diskOrders()[0].legs.find((l) => l.assetId === 'tsla').error, 'Not sent to your wallet yet')
  assert.equal(ctx.world.sent.length, 2, 'the two companies of the first approval were sent once')
  assert.equal(ctx.wallet.calls.sign.length, 2, 'the wallet is not opened again by the restart')
})

test('BUG: killed while the second approval is open: Retry on the same order buys the company that was never asked, and nothing is bought twice', async () => {
  const ctx = await killedAtSecondApproval()
  const order = diskOrders()[0]
  await ctx.app.buy.retryLegs(order.id, ctx.wallet)
  await ctx.app.orders.settleOrder(order.id)
  assert.deepEqual(legStates(), ALL)
  assert.equal(diskOrders().length, 1, 'one order for the period')
  assert.equal(ctx.world.sent.length, 3, 'each company was sent once')
})

test('sign-and-send wallet, killed while the wallet is open: the intent legs hold their companies and nothing is sent by the app', async () => {
  const ctx = await setup({ wallet: { caps: SIGN_AND_SEND, behaviour: () => 'hang' } })
  await startBuy(ctx)
  await until(() => ctx.wallet.calls.signAndSend.length === 1, 'wallet open')
  assert.deepEqual(legStates(), { nflx: 'sent', aapl: 'sent', tsla: 'sent' })
  assert.deepEqual(Object.values(sigsOnDisk()), ['', '', ''])
  await restart(ctx)
  const mark = ctx.world.calls.length
  await ctx.app.orders.resumePending()
  const asked = ctx.world.calls.slice(mark)
  assert.equal(asked.filter((c) => c.name === 'getSignaturesForAddress').length, 6, 'each of the three unknown legs is looked up in the wallet history: its token account under both token programs')
  assert.ok(asked.every((c) => ['getEpochInfo', 'getFirstAvailableBlock', 'getSignaturesForAddress'].includes(c.name)), 'the history lookup only reads: ' + asked.map((c) => c.name))
  assert.equal(ctx.world.sent.length, 0, 'the app sends nothing')
  assert.equal(ctx.wallet.calls.signAndSend.length, 1, 'the wallet is not opened again')
  assert.equal(ctx.wallet.calls.sign.length, 0)
  assert.deepEqual(legStates(), { nflx: 'sent', aapl: 'sent', tsla: 'sent' }, 'nothing found in the history and less than ten minutes passed: the legs stay unknown')
  assert.deepEqual(Object.values(sigsOnDisk()), ['', '', ''])
  await refuses(ctx, quote(ctx), /already bought or in progress/)
  await refuses(ctx, ctx.app.buy.retryLegs(diskOrders()[0].id, ctx.wallet), /Nothing to retry in this basket/)
})

test('GAP: sign-and-send wallet sent the transactions and the app was killed before it learned the signatures: after a restart no leg stays sent with no signature for ever', async () => {
  const ctx = await setup({ wallet: { caps: SIGN_AND_SEND, behaviour: () => ({ killAfterSend: true }) } })
  await startBuy(ctx)
  await until(() => proc.dead, 'killed')
  assert.equal(ctx.world.landed.size, 3, 'the wallet really sent all three')
  await restart(ctx)
  await ctx.app.orders.resumePending()
  const stuck = diskOrders()[0].legs.filter((l) => l.status === 'sent' && l.signature === '')
  assert.deepEqual(stuck.map((l) => l.assetId), [], 'these legs hold their companies and can never be confirmed, failed or retried')
})
