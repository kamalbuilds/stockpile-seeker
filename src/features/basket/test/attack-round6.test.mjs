// Sixth attack on the money path: only what changed between c6dd873 and b3039c1. Each test states what SHOULD happen, so a red test is a hole that still works.
// The report is .progress/ATTACK-ROUND-6.md. Run: node --test src/features/basket/test/attack-round6.test.mjs
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { clock, diskOrders, MINT, makeWallet, proc, quote, restart, retry, setup, SRC, tick, until } from './harness.mjs'

const ONE = [['aapl', 100]]
const TWO = [['nflx', 200], ['aapl', 150]]
const OLD = MINT('aapl')
const NEW = MINT('tsla')
const caps = (feature, max = 10) => ({ max_transactions_per_request: max, features: ['solana:' + feature] })
const SEND = caps('signAndSendTransaction')
const leg = (id = 'aapl') => diskOrders().flatMap((o) => o.legs).find((l) => l.assetId === id)
const bought = (ctx) => [...ctx.world.landed.values()].filter((l) => !l.err).map((l) => l.id)
const said = (p) => p.then(() => 'bought', (e) => e.message)
// The service now names another issuer's token of Apple as the best one.
const flip = (ctx, mint, decimals) => (ctx.world.shelf.aapl = { ...ctx.world.shelf.aapl, mint, decimals, symbol: mint === NEW ? 'AAPL' : 'AAPLx', issuer: mint === NEW ? 'Ondo Finance' : 'xStocks' })
const stay = (ctx, fate) => (ctx.world.mints[OLD].fate = fate)

// A one-company basket whose first try was refused on chain, bought with a wallet that only signs.
async function rejected(opts = {}) {
  const ctx = await setup({ habits: ONE, ...opts, worldTweaks: (w) => (w.cfg('aapl').fate = 'fail') })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(leg().status, 'failed')
  stay(ctx, 'confirm')
  return { ctx, id: res.order.id, order: () => ctx.app.orders.getOrders()[0] }
}
// One that never reached a block and whose time ran out.
async function expired() {
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => ((w.cfg('aapl').fate = 'drop'), (w.freshValidFor = 0)) })
  ctx.world.onCall = (c) => void (c.name === 'getEpochInfo' && c.n === 1 && (ctx.world.height = 1001))
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  ctx.world.onCall = undefined
  ctx.world.freshValidFor = undefined
  assert.equal(leg().status, 'expired')
  stay(ctx, 'confirm')
  return { ctx, id: res.order.id, order: () => ctx.app.orders.getOrders()[0] }
}

// ---------- 1. a leg that never left the app is the safest one to move ----------

test('move: a leg the wallet was never asked to send (the second approval was declined) can take the new token', async () => {
  const ctx = await setup({ habits: TWO, wallet: { caps: caps('signTransactions', 1), behaviour: (_, { request }) => (request === 2 ? 'decline' : 'sign') } })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  const left = diskOrders()[0].legs.find((l) => l.status === 'failed')
  assert.deepEqual([left.assetId, left.signature, left.tx], ['aapl', '', ''])
  ctx.wallet.behaviour = () => 'sign'
  flip(ctx, NEW, 8)
  assert.equal(await said(retry(ctx, res.order.id)), 'bought')
})

test('move: a Retry on the new token that ran out of time in the wallet, unsigned, can go back to the first token', async () => {
  const { ctx, id } = await rejected()
  flip(ctx, NEW, 8)
  let open
  ctx.wallet.behaviour = () => ((open = true), { wait: new Promise(() => {}) })
  const first = retry(ctx, id).catch((e) => e)
  await until(() => open, 'wallet open')
  clock.now += 62_000
  await first
  const l = leg()
  assert.deepEqual([l.status, l.signature], ['failed', ''])
  ctx.wallet.behaviour = () => 'sign'
  flip(ctx, OLD, 8)
  assert.equal(await said(retry(ctx, id)), 'bought')
})

// ---------- 2. the review and what is bought ----------

test('review: decimals, symbol and share size of the new token are the ones reviewed, built and saved', async () => {
  const { ctx, id, order } = await rejected()
  flip(ctx, NEW, 8)
  const q = await ctx.app.buy.quoteRetry(order(), ['aapl'], ctx.wallet)
  assert.deepEqual([q.legs[0].mint, q.legs[0].decimals, q.legs[0].symbol, q.legs[0].issuer], [NEW, 8, 'AAPL', 'Ondo Finance'])
  await ctx.app.buy.retryLegs(id, ctx.wallet, q)
  await ctx.app.orders.settleOrder(id)
  assert.deepEqual([leg().mint, leg().symbol, leg().outAmount, leg().status], [NEW, 'AAPL', q.legs[0].outAmount, 'confirmed'])
})

test('review: a token whose size does not fit its decimals is refused, not bought at a wrong share count', async () => {
  const { ctx, id } = await rejected()
  // The harness pays out units for 8 decimals, so 10 reads as a hundredth of the shares.
  flip(ctx, NEW, 10)
  const words = await said(retry(ctx, id))
  assert.match(words, /above the reference price/)
  assert.deepEqual(bought(ctx), [])
})

test('review: the best token flips back between the review and the approval: the reviewed token is bought, once', async () => {
  const { ctx, id, order } = await rejected()
  flip(ctx, NEW, 8)
  const q = await ctx.app.buy.quoteRetry(order(), ['aapl'], ctx.wallet)
  flip(ctx, OLD, 8)
  await ctx.app.buy.retryLegs(id, ctx.wallet, q)
  await ctx.app.orders.settleOrder(id)
  assert.deepEqual([leg().mint, bought(ctx).length], [NEW, 1])
  assert.match(await said(ctx.app.buy.retryLegs(id, ctx.wallet, q)), /Nothing to retry/)
  assert.equal(bought(ctx).length, 1)
})

test('review: two reviews, one for each token, approved one after the other or at once, buy once', async () => {
  for (const together of [false, true]) {
    const { ctx, id, order } = await rejected()
    const a = await ctx.app.buy.quoteRetry(order(), ['aapl'], ctx.wallet)
    flip(ctx, NEW, 8)
    const b = await ctx.app.buy.quoteRetry(order(), ['aapl'], ctx.wallet)
    if (together) await Promise.allSettled([ctx.app.buy.retryLegs(id, ctx.wallet, a), ctx.app.buy.retryLegs(id, ctx.wallet, b)])
    else for (const q of [a, b]) await ctx.app.buy.retryLegs(id, ctx.wallet, q).catch(() => {})
    await ctx.app.orders.settleOrder(id)
    assert.equal(bought(ctx).length, 1)
  }
})

// ---------- 3. a late landing of the first token ----------

// A node said the first try was gone, and it was not. Rare: every read before the Retry had to miss it.
const landsLate = (ctx, signature) => ctx.world.landed.set(signature, { id: 'aapl', err: null, status: 'confirmed', slot: ctx.world.height, old: true })

test('late: the first try shows up on chain after the review and before the approval: nothing more is bought', async () => {
  const { ctx, id, order } = await expired()
  const old = leg().signature
  flip(ctx, NEW, 8)
  const q = await ctx.app.buy.quoteRetry(order(), ['aapl'], ctx.wallet)
  landsLate(ctx, old)
  assert.match(await said(ctx.app.buy.retryLegs(id, ctx.wallet, q)), /Nothing to retry/)
  assert.deepEqual([leg().status, leg().mint, leg().signature], ['confirmed', OLD, old])
})

test('late: the first try lands after the Retry on the new token was refused by the chain: the receipt names the token that was really bought', async () => {
  const { ctx, id } = await expired()
  const old = { ...leg() }
  flip(ctx, NEW, 8)
  ctx.world.mints[NEW].fate = 'fail'
  await retry(ctx, id)
  await ctx.app.orders.settleOrder(id)
  assert.deepEqual([leg().status, leg().mint], ['failed', NEW])
  landsLate(ctx, old.signature)
  await restart(ctx)
  await ctx.app.orders.resumePending()
  assert.deepEqual([leg().status, leg().signature], ['confirmed', old.signature], 'the late landing is found')
  assert.deepEqual([leg().mint, leg().symbol], [OLD, old.symbol], 'the receipt says ' + leg().symbol + ' but the wallet holds ' + old.symbol)
})

test('late: both tokens were bought: the receipt says so and names the other token', async () => {
  const { ctx, id } = await expired()
  const old = { ...leg() }
  flip(ctx, NEW, 8)
  await retry(ctx, id)
  await ctx.app.orders.settleOrder(id)
  landsLate(ctx, old.signature)
  await restart(ctx)
  await ctx.app.orders.resumePending()
  assert.equal(leg().status, 'confirmed')
  assert.match(leg().error ?? '', /earlier attempt of this purchase also landed/)
  assert.match(leg().error ?? '', new RegExp(old.symbol + '\\b'), 'shown: ' + leg().error)
})

// ---------- 4. the app dies while a leg moves ----------

for (const [name, first, wallet] of [['sign-only', rejected, undefined], ['sign-only, after an expired try', expired, undefined], ['sign-and-send', rejected, SEND]])
  test('kill sweep: Retry onto the new token, ' + name + ', killed before and after every network call: one purchase, and a record of the token bought', async () => {
    const run = async (n, when) => {
      const { ctx, id } = await first()
      flip(ctx, NEW, 8)
      if (wallet) ctx.wallet.caps = wallet
      clock.now += 6 * 60_000
      const from = ctx.world.calls.length
      if (n !== undefined) ctx.world.killOn(() => ctx.world.calls.length === from + n, when)
      let over = false
      retry(ctx, id).then(async () => ctx.app.orders.settleOrder(id)).catch(() => {}).finally(() => (over = true))
      await until(() => over || proc.dead, 'done or dead')
      if (n === undefined) return ctx.world.calls.length - from
      await restart(ctx)
      await ctx.app.orders.resumePending()
      await tick(5)
      const l = leg()
      if (l.status === 'failed' || l.status === 'expired') {
        await retry(ctx, id).catch(() => {})
        await ctx.app.orders.settleOrder(id)
      }
      const where = when + ' call ' + n + ', leg ' + leg().status + ' ' + leg().mint
      assert.ok(bought(ctx).length <= 1, 'bought ' + bought(ctx).length + ' times, killed ' + where)
      if (leg().status === 'confirmed') assert.equal(bought(ctx).length, 1, where)
      if (!wallet) assert.equal(bought(ctx).length, 1, where)
      const real = bought(ctx)[0]
      if (real) assert.equal(leg().mint, real === 'tsla' ? NEW : OLD, where)
      return leg().status
    }
    const calls = await run()
    const ends = {}
    for (let n = 1; n <= calls; n++) for (const when of ['before', 'after']) {
      const end = await run(n, when)
      ends[end] = (ends[end] ?? 0) + 1
    }
    console.log('# kill points, moved Retry, ' + name + ': ' + calls * 2 + ' ' + JSON.stringify(ends))
  })

// ---------- 5. a wallet that sends for itself keeps its token ----------

test('handed: a leg moved to the new token and then handed to a sending wallet stays there, and a late landing of it is found', async () => {
  const { ctx, id, order } = await rejected()
  flip(ctx, NEW, 8)
  ctx.wallet.caps = SEND
  clock.now += 6 * 60_000
  let held
  ctx.wallet.behaviour = (txs) => ((held = txs[0]), 'hang')
  retry(ctx, id).catch(() => {})
  await until(() => held, 'wallet open')
  await restart(ctx)
  assert.deepEqual([leg().mint, leg().status, leg().walletSent], [NEW, 'sent', true])
  flip(ctx, OLD, 8)
  assert.match(await said(ctx.app.buy.quoteRetry(order(), ['aapl'], ctx.wallet)), /Nothing to retry/)
  const { getBase64EncodedWireTransaction, signTransaction } = await import('@solana/kit')
  const { submit } = await import('./harness.mjs')
  await submit(ctx.world, getBase64EncodedWireTransaction(await signTransaction([ctx.wallet.signer.keyPair], held)))
  await ctx.app.orders.resumePending()
  assert.deepEqual([leg().status, leg().mint, bought(ctx).length], ['confirmed', NEW, 1])
})

// ---------- 6. the kept answer what a wallet supports ----------

test('support: a late answer of one wallet is never used for another address', async () => {
  const ctx = await setup({ habits: ONE, wallet: { caps: SEND } })
  const real = ctx.wallet.connectAnd
  ctx.wallet.connectAnd = async (fn) => {
    const from = clock.now
    await until(() => clock.now >= from + 70_000, '70 seconds')
    return real(fn)
  }
  await assert.rejects(quote(ctx), /did not answer/)
  const second = await makeWallet(ctx.world)
  clock.now += 15_000
  await until(() => ctx.wallet.calls.caps === 1, 'the late answer')
  const q = await quote({ ...ctx, wallet: second })
  assert.deepEqual([second.calls.caps, q.mode], [1, 'sign'])
})

test('support: a late answer does not replace a newer one for the same address, from another wallet app', async () => {
  const ctx = await setup({ habits: ONE, wallet: { caps: SEND } })
  const real = ctx.wallet.connectAnd
  let answer
  ctx.wallet.connectAnd = async (fn) => {
    await new Promise((r) => (answer = r))
    return real(fn)
  }
  const first = quote(ctx).catch((e) => e.message)
  await until(() => answer, 'asked')
  clock.now += 61_000
  assert.match(await first, /did not answer/)
  // The same key in another wallet app, one that only signs.
  const newer = { ...ctx.wallet, connectAnd: async (fn) => fn({ getCapabilities: async () => caps('signTransactions') }) }
  assert.equal((await quote({ ...ctx, wallet: newer })).mode, 'sign')
  answer()
  await tick(5)
  assert.equal((await quote({ ...ctx, wallet: newer })).mode, 'sign')
})

// ---------- 7. a busy node before anything was signed ----------

test('words: a review that fails because the node is busy (429) does not say the network refused a transaction', async () => {
  const ctx = await setup()
  const load = (rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
  const [{ quoteBuy }, { friendlyError }] = await Promise.all([load('features/shelf/util/buy.ts'), load('features/shell/util/friendly-error.ts')])
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (String(init?.body).includes('"getMultipleAccounts"')) throw new Error('Solana error #8100002; Decode this error by running npx @solana/errors decode')
    return real(url, init)
  }
  const e = await quoteBuy(2, 'USDC', OLD, ctx.wallet.account.address).then(() => null, (x) => x)
  // What the panel shows: formatError is friendlyError.
  assert.doesNotMatch(friendlyError(e), /did not accept this transaction/)
})
