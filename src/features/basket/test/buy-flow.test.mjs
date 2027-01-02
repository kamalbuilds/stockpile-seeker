import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ataOf, diskOrders, legStates, quote, refuses, RENT, setup, sigOfTx, until, USDC } from './harness.mjs'

const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const settled = async (ctx, res) => (await ctx.app.orders.settleOrder(res.order.id)) ?? diskOrders()[0]

test('all legs succeed: one approval, signed legs on disk before any send, every leg confirmed with its own signature', async () => {
  const ctx = await setup({
    worldTweaks: (w) => {
      w.shelf.nflx.multiplier = 10
      // One raw token is ten shares, so a tenth as many come out for the same dollars: $100 a share, as the reference says.
      w.mints[w.mintOf('nflx')].rate = 0.1
    },
  })
  const { world, wallet, app } = ctx
  const q = await quote(ctx)
  assert.equal(q.mode, 'sign')
  assert.equal(q.approvals, 1)
  assert.deepEqual(q.legs.map((l) => [l.assetId, l.micros]), [['nflx', 2_000_000], ['aapl', 1_500_000], ['tsla', 1_500_000]])
  assert.equal(q.budgetMicros, 5_000_000)
  assert.equal(q.legs[0].shares, 0.02, 'shares apply the multiplier once to the raw amount')
  assert.equal(q.legs[1].shares, 0.015)
  assert.equal(q.cost.newAccounts, 3)
  assert.equal(q.cost.rentLamports, 3 * RENT)
  assert.equal(q.cost.feeLamports, 3 * 5090)
  assert.equal(q.cost.totalMicros, Math.ceil(((3 * 5090 + 3 * RENT) * 200_000_000) / 1e9))

  let onDiskAtFirstSend = null
  world.onCall = (c) => {
    if (c.name === 'sendTransaction') onDiskAtFirstSend ??= diskOrders()
  }
  const res = await app.buy.buyBasket(q, wallet)
  assert.ok(onDiskAtFirstSend, 'the app sent something')
  assert.equal(onDiskAtFirstSend.length, 1)
  assert.deepEqual(onDiskAtFirstSend[0].legs.map((l) => l.status), ['signed', 'signed', 'signed'])
  assert.ok(onDiskAtFirstSend[0].legs.every((l) => l.signature && l.lastValidBlockHeight > 0 && l.tx), 'signature, expiry and transaction saved before sending')
  assert.ok(onDiskAtFirstSend[0].legs.every((l) => sigOfTx(l.tx) === l.signature), 'the saved transaction carries the saved signature')

  await settled(ctx, res)
  const [order] = diskOrders()
  assert.equal(order.week, '2026-12-25')
  assert.equal(order.owner, wallet.account.address)
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' })
  assert.deepEqual(res.skipped, [])
  assert.equal(wallet.calls.sign.length, 1, 'exactly one approval')
  assert.deepEqual(wallet.calls.sign[0], ['nflx', 'aapl', 'tsla'])
  assert.deepEqual(world.sent.map((s) => s.sig).sort(), order.legs.map((l) => l.signature).sort(), 'each signed transaction was sent exactly once')
  assert.equal(new Set(order.legs.map((l) => l.signature)).size, 3)
  assert.ok(order.legs.every((l) => l.attempt === 0 && l.prevSignatures.length === 0 && l.error === null))
})

test('every transaction was simulated before the wallet was asked', async () => {
  const ctx = await setup()
  const q = await quote(ctx)
  let simulatedWhenAsked = -1
  ctx.wallet.behaviour = () => {
    simulatedWhenAsked = ctx.world.calls.filter((c) => c.name === 'simulateTransaction').length
    return 'sign'
  }
  await ctx.app.buy.buyBasket(q, ctx.wallet)
  assert.equal(simulatedWhenAsked, 6, 'three at quote time and three more when the legs were rebuilt for the wallet')
  const buySims = ctx.world.capture.simulate.slice(3)
  assert.deepEqual(buySims.map((s) => s.id), ['nflx', 'aapl', 'tsla'])
  assert.ok(buySims.every((s) => s.config.sigVerify === false && s.config.replaceRecentBlockhash === true))
  const owner = ctx.wallet.account.address
  for (const s of buySims) {
    const want = [owner, await ataOf(owner, TOKEN, USDC), await ataOf(owner, TOKEN22, ctx.world.mintOf(s.id))]
    assert.deepEqual([...s.config.accounts.addresses].sort(), want.sort(), s.id + ': the wallet SOL, its USDC account and the output account are read back')
  }
  const names = ctx.world.calls.map((c) => c.name)
  let prev = -1
  names.forEach((n, i) => {
    if (n !== 'simulateTransaction') return
    assert.ok(names.slice(prev + 1, i).includes('getMultipleAccounts'), 'the accounts were read before the simulation at call ' + i)
    prev = i
  })
})

for (const [max, requests] of [[1, [1, 1, 1]], [2, [2, 1]], [3, [3]], [10, [3]]]) {
  test('maximum ' + max + ' transaction(s) per request: ' + requests.length + ' approval(s), never more in one request than allowed', async () => {
    const ctx = await setup({ wallet: { caps: { max_transactions_per_request: max, features: ['solana:signTransactions'] } } })
    const q = await quote(ctx)
    assert.equal(q.approvals, requests.length)
    assert.equal(q.maxPerRequest, max)
    const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
    await settled(ctx, res)
    assert.deepEqual(ctx.wallet.calls.sign.map((c) => c.length), requests)
    assert.deepEqual(ctx.wallet.calls.sign.flat(), ['nflx', 'aapl', 'tsla'])
    assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' })
    assert.equal(ctx.world.sent.length, 3)
  })
}

const capsCases = [
  ['no maximum counts as one transaction per approval', { features: ['solana:signTransactions'] }, 3],
  ['a zero maximum counts as one', { max_transactions_per_request: 0, features: ['solana:signTransactions'] }, 3],
  ['a negative maximum counts as one', { max_transactions_per_request: -4, features: ['solana:signTransactions'] }, 3],
  ['a fractional maximum counts as one', { max_transactions_per_request: 2.5, features: ['solana:signTransactions'] }, 3],
  ['a maximum sent as text counts as one', { max_transactions_per_request: '3', features: ['solana:signTransactions'] }, 3],
  ['features absent: a legacy wallet is treated as able to sign', { max_transactions_per_request: 3 }, 1],
]
for (const [name, caps, approvals] of capsCases) {
  test('capabilities: ' + name, async () => {
    const ctx = await setup({ wallet: { caps } })
    const q = await quote(ctx)
    assert.equal(q.mode, 'sign')
    assert.equal(q.approvals, approvals)
    const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
    await settled(ctx, res)
    assert.equal(ctx.wallet.calls.sign.length, approvals)
    assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' })
  })
}

const noStart = [
  ['the wallet returns no capabilities', { caps: null }, /did not say what it supports/],
  ['the wallet cannot be reached', { connectFails: true }, /Could not read what your wallet supports: wallet closed/],
  ['the wallet lists neither signing feature', { caps: { max_transactions_per_request: 3, features: ['solana:cloneAuthorization'] } }, /cannot sign transactions for a basket/],
]
for (const [name, walletOpts, re] of noStart) {
  test('capabilities missing: ' + name + ', so the basket does not start', async () => {
    const ctx = await setup({ wallet: walletOpts })
    await refuses(ctx, quote(ctx), re)
    assert.deepEqual(diskOrders(), [])
    assert.equal(ctx.wallet.calls.sign.length + ctx.wallet.calls.signAndSend.length, 0)
    assert.equal(ctx.world.calls.filter((c) => c.name === 'quote' || c.name === 'swap').length, 0, 'nothing was quoted for a wallet that cannot sign')
  })
}

test('capabilities: a wallet that offers both signing features is asked to sign, not to sign and send', async () => {
  const ctx = await setup({ wallet: { caps: { max_transactions_per_request: 5, features: ['solana:signAndSendTransaction', 'solana:signTransactions'] } } })
  const q = await quote(ctx)
  assert.equal(q.mode, 'sign')
  await ctx.app.buy.buyBasket(q, ctx.wallet)
  assert.equal(ctx.wallet.calls.signAndSend.length, 0)
  assert.equal(ctx.wallet.calls.sign.length, 1)
})

test('a quote made for a wallet that could sign is refused at buy time when this launch finds the wallet cannot', async () => {
  const ctx = await setup()
  const q = await quote(ctx)
  ctx.wallet.caps = { max_transactions_per_request: 3, features: [] , supports_sign_and_send_transactions: false }
  ctx.wallet.caps.features = ['solana:cloneAuthorization']
  const { restart } = await import('./harness.mjs')
  await restart(ctx)
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /cannot sign transactions for a basket/)
  assert.deepEqual(diskOrders(), [])
  assert.equal(ctx.wallet.calls.sign.length, 0)
})

const sendOnly = { max_transactions_per_request: 10, features: ['solana:signAndSendTransaction'] }

test('a wallet with no signTransactions signs and sends: intent legs on disk first, signatures adopted, the app never broadcasts', async () => {
  const ctx = await setup({ wallet: { caps: sendOnly } })
  let atWallet = null
  ctx.wallet.behaviour = () => {
    atWallet = diskOrders()
    return 'sign'
  }
  const q = await quote(ctx)
  assert.equal(q.mode, 'signAndSend')
  assert.equal(q.approvals, 1)
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  assert.deepEqual(atWallet[0].legs.map((l) => [l.assetId, l.status, l.signature]), [['nflx', 'sent', ''], ['aapl', 'sent', ''], ['tsla', 'sent', '']], 'intent legs are saved before the wallet is asked')
  await settled(ctx, res)
  assert.equal(ctx.wallet.calls.sign.length, 0, 'signTransactions is never called')
  assert.equal(ctx.wallet.calls.signAndSend.length, 1)
  assert.equal(ctx.world.calls.filter((c) => c.name === 'sendTransaction').length, 0, 'the wallet sent, the app did not send again')
  const [order] = diskOrders()
  assert.deepEqual(order.legs.map((l) => l.signature).sort(), ctx.world.sent.map((s) => s.sig).sort(), 'the wallet signatures were adopted')
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' })
})

test('sign-and-send with one transaction per approval: a decline on the second approval fails that leg and releases the unasked one', async () => {
  const ctx = await setup({ wallet: { caps: { max_transactions_per_request: 1, features: ['solana:signAndSendTransaction'] } } })
  ctx.wallet.behaviour = (_t, { request }) => (request === 2 ? 'decline' : 'sign')
  const q = await quote(ctx)
  assert.equal(q.approvals, 3)
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settled(ctx, res)
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'failed', tsla: 'failed' })
  assert.equal(ctx.wallet.calls.signAndSend.length, 2, 'the third approval was never asked for')
  assert.deepEqual(res.skipped.map((s) => s.assetId).sort(), ['aapl', 'tsla'])
  assert.deepEqual(ctx.world.sent.map((s) => s.id), ['nflx'])
  const order = diskOrders()[0]
  assert.match(order.legs.find((l) => l.assetId === 'tsla').error, /earlier approval failed/)
  assert.match(order.legs.find((l) => l.assetId === 'aapl').error, /Nothing was signed/)
})

test('sign-and-send declined at the first approval: nothing sent, the order is dropped and the same basket buys fresh', async () => {
  const ctx = await setup({ wallet: { caps: sendOnly, behaviour: () => 'decline' } })
  const q = await quote(ctx)
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /Nothing was signed in your wallet/)
  assert.deepEqual(diskOrders(), [])
  assert.equal(ctx.world.sent.length, 0)
  ctx.wallet.behaviour = () => 'sign'
  const again = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await settled(ctx, again)
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' })
  assert.deepEqual(diskOrders()[0].legs.map((l) => l.attempt), [0, 0, 0])
})

test('sign-and-send: a wallet that returns fewer signatures than it was given still has every returned signature adopted', async () => {
  const ctx = await setup({ wallet: { caps: sendOnly, behaviour: () => ({ fewer: 2 }) } })
  const q = await quote(ctx)
  await ctx.app.buy.buyBasket(q, ctx.wallet).catch(() => {})
  const sigs = diskOrders()[0].legs.map((l) => l.signature).filter(Boolean)
  assert.equal(ctx.world.sent.length, 3, 'the wallet sent all three')
  assert.equal(sigs.length, 2, 'BUG: the two signatures the wallet did return are lost with the third, so two bought legs can never be confirmed')
})

test('concurrent purchases: a second buy while the first waits on the wallet is refused, and the lock clears afterwards', async () => {
  let release
  const gate = new Promise((r) => (release = r))
  const ctx = await setup({ wallet: { behaviour: () => ({ wait: gate }) } })
  const q = await quote(ctx)
  const first = ctx.app.buy.buyBasket(q, ctx.wallet)
  await until(() => ctx.wallet.calls.sign.length === 1, 'first buy reaches the wallet')
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /already running/)
  assert.equal(ctx.wallet.calls.sign.length, 1, 'the second buy never reached the wallet')
  release()
  const res = await first
  await settled(ctx, res)
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' })
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /already bought or in progress/)
})
