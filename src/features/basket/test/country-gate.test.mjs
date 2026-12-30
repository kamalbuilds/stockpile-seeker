// A single buy asks our service for the caller's country right before it executes. Blocked or unreachable means nothing is signed. Selling never asks.
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { SRC, setup } from './harness.mjs'
import { disk } from './mmkv-double.mjs'

const COUNTRY = 'https://shelf-api-rose.vercel.app/api/country'
const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const shelfDisk = () => JSON.parse(disk.get('shelf-buys:orders') ?? '[]')

// The service answers the country question as told. Every other call goes on to the fake network.
function service(answer) {
  const real = globalThis.fetch
  const asked = []
  globalThis.fetch = async (url, init) => {
    if (String(url) !== COUNTRY) return real(url, init)
    asked.push(init)
    return answer()
  }
  return asked
}
const json = (status, body) => new Response(JSON.stringify(body), { status })

async function buyCtx(country = 'IN') {
  const ctx = await setup({ country })
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const q = await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address)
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
  const { wallet, buy } = await buyCtx('IN')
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
    () => json(503, { error: 'Your country could not be read' }),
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
  const asked = service(() => json(200, { country: 'DE' }))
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
