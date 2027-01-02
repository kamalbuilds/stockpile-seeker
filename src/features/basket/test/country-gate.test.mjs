// A single buy asks our service for the caller's country right before it executes. Blocked or unreachable means nothing is signed. Selling never asks.
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { MINT, SRC, quote, setup } from './harness.mjs'
import { disk } from './mmkv-double.mjs'

const COUNTRY = 'https://shelf-api-rose.vercel.app/api/country'
const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const shelfDisk = () => JSON.parse(disk.get('shelf-buys:orders') ?? '[]')

// The service answers the country question as told. Every other call goes on to the fake network.
function service(answer) {
  const real = globalThis.fetch
  const asked = []
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith(COUNTRY)) return real(url, init)
    asked.push(init)
    return answer()
  }
  return asked
}
const json = (status, body) => new Response(JSON.stringify(body), { status })

async function buyCtx(country = 'AE', stock = 'aapl') {
  const ctx = await setup({ country })
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const q = await quoteBuy(2, 'USDC', ctx.world.mintOf(stock), ctx.wallet.account.address)
  const wallet = {
    calls: 0,
    chain: 'solana:mainnet',
    account: ctx.wallet.account,
    async signAndSendTransaction() {
      this.calls++
      return [new Uint8Array(64).fill(7)]
    },
  }
  return { ctx, q, wallet, buy: () => executeBuy(wallet, ctx.wallet.account.address, q) }
}

test('a US caller who picked India on the phone is refused: nothing signed, nothing saved', async () => {
  const { wallet, buy } = await buyCtx('AE')
  const asked = service(() => json(451, { error: 'blocked', country: 'US' }))
  await assert.rejects(buy(), /Buying is not available in your country/)
  assert.equal(asked.length, 1)
  assert.equal(wallet.calls, 0)
  assert.deepEqual(shelfDisk(), [])
})

test('the service cannot be reached: refused with a retry message, nothing signed or saved', async () => {
  for (const answer of [
    () => {
      throw new TypeError('Network request failed')
    },
    () => json(503, { error: 'down' }),
    () => json(502, { error: 'down' }),
    () => new Response('<html>', { status: 404 }),
  ]) {
    const { wallet, buy } = await buyCtx()
    service(answer)
    await assert.rejects(buy(), /Could not check that buying is available in your country, so nothing was signed\. Try again\./)
    assert.equal(wallet.calls, 0)
    assert.deepEqual(shelfDisk(), [])
  }
})

test('an allowed country buys, and the question is asked fresh on every buy and never from a cache', async () => {
  const { wallet, buy } = await buyCtx()
  const asked = service(() => json(200, { country: 'DE', issuers: ['xStocks'] }))
  await buy()
  assert.equal(wallet.calls, 1)
  assert.equal(shelfDisk().length, 1)
  assert.equal(asked.length, 1)
  assert.equal(asked[0].cache, 'no-store')
})

test('selling is never blocked: a sale goes through while the service says blocked, and never asks', async () => {
  const STOCK_RAW = 200_000_000n
  const ctx = await setup({ worldTweaks: (w) => void (w.hold[w.mintOf('aapl')] = STOCK_RAW) })
  const asked = service(() => json(451, { error: 'blocked', country: 'US' }))
  const [sell, store] = await Promise.all([load(ctx, 'features/sell/util/sell.ts'), load(ctx, 'features/sell/data-access/sell-orders.ts')])
  const ref = { assetId: null, name: 'Apple', symbol: 'AAPLx', price: null }
  const q = await sell.quoteSale(ctx.wallet.account.address, ctx.world.mintOf('aapl'), ref, { kind: 'percent', percent: 50 }, ctx.wallet)
  const order = await sell.sellToken(q, ctx.wallet)
  const done = await store.settleSell(order.id)
  assert.deepEqual(done.legs.map((l) => l.status), ['confirmed'])
  assert.equal(asked.length, 0)
})

test('a token whose issuer is not offered here is refused before the wallet: Ondo where the service offers only xStocks', async () => {
  // A quote for the token that the list in the app knows as Ondo's Apple.
  const { ctx, q, wallet } = await buyCtx('AE', 'tsla')
  assert.equal(q.outputMint, MINT('tsla'))
  const { executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const asset = { company: 'aapl', mint: q.outputMint, issuer: 'Ondo Finance', name: 'Apple', symbol: 'AAPLon', decimals: 8, multiplier: 1, reference: 100 }
  const asked = service(() => json(200, { country: 'DE', issuers: ['xStocks'] }))
  await assert.rejects(executeBuy(wallet, ctx.wallet.account.address, q, asset), /cannot be bought where you are/)
  assert.equal(asked.length, 1)
  assert.equal(wallet.calls, 0)
  assert.deepEqual(shelfDisk(), [])
})

test('a basket is asked about again right before the wallet: blocked, unreadable or Ondo in a limited country signs nothing', async () => {
  for (const [answer, said] of [
    [() => json(451, { error: 'blocked', country: 'IN' }), /Buying is not available in your country/],
    [() => json(503, { error: 'Your country could not be read' }), /Your country could not be read, so buying is off/],
    [() => json(500, { error: 'down' }), /Could not check that buying is available/],
    [() => json(200, { country: 'DE', issuers: ['Ondo Finance'] }), /cannot be bought where you are/],
  ]) {
    const ctx = await setup()
    const q = await quote(ctx)
    const real = globalThis.fetch
    globalThis.fetch = async (input, init) => (String(input).startsWith(COUNTRY) ? answer() : real(input, init))
    await assert.rejects(ctx.app.buy.buyBasket(q, ctx.wallet), said)
    assert.equal(ctx.wallet.calls.sign.length + ctx.wallet.calls.signAndSend.length, 0)
    assert.equal(ctx.app.orders.getOrders().length, 0)
  }
})

test('the one shared answer: only a clear 200 allows, a failed check keeps the last clear one, and the wallet step records a refusal', async () => {
  const { ctx, q, wallet } = await buyCtx()
  const { askCountry, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const { $answers, gateOf } = await load(ctx, 'features/basket/util/buy-gate.ts')
  const now = () => gateOf(null, $answers.get().AE).state
  $answers.set({})
  assert.equal(now(), 'unknown')
  const dropped = () => {
    throw new TypeError('Network request failed')
  }
  for (const [answer, state] of [
    [dropped, 'unknown'],
    [() => json(500, { error: 'down' }), 'unknown'],
    [() => json(429, {}), 'unknown'],
    [() => new Response('<html>', { status: 503 }), 'unknown'],
    [() => json(200, { country: 'DE' }), 'unknown'],
    [() => json(200, { country: 'DE', issuers: ['xStocks'] }), 'allowed'],
    [dropped, 'allowed'],
    [() => json(451, { error: 'blocked', country: 'IN' }), 'refused'],
    [dropped, 'refused'],
    [() => json(500, {}), 'refused'],
    [() => json(503, { error: 'Your country could not be read' }), 'refused'],
    [() => json(200, { country: 'DE', issuers: ['xStocks'] }), 'allowed'],
  ]) {
    service(answer)
    await askCountry('AE')
    assert.equal(now(), state)
  }
  // The buy itself hears a refusal: every screen has it at once, with no further check.
  service(() => json(451, { error: 'blocked', country: 'IN' }))
  await assert.rejects(executeBuy(wallet, ctx.wallet.account.address, q), /not available/)
  assert.equal(now(), 'refused')
  // The phone's own blocked country refuses whatever the service last said.
  assert.equal(gateOf('blocked here', { state: 'allowed' }).state, 'refused')
})

test('a wallet that only sends is recognised on a single buy', async () => {
  const { ctx } = await buyCtx()
  const { singleBuyWallet } = await load(ctx, 'features/shelf/util/buy.ts')
  const sends = { chain: 'solana:mainnet', account: ctx.wallet.account, signAndSendTransaction: async () => [] }
  assert.equal(await singleBuyWallet(sends, ctx.wallet.account.address), 'signAndSend')
  assert.equal(await singleBuyWallet(ctx.wallet, ctx.wallet.account.address), 'sign')
})
