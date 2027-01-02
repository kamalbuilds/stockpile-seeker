// The minimum a review shows is the minimum the person signs. Each test moves the market or bends Jupiter's answer
// between the review and the wallet, then reads the floor from the bytes the wallet was handed.
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from '@solana/kit'

import { quote, setup, SRC } from './harness.mjs'

const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const REF = { assetId: null, name: 'Apple', symbol: 'AAPLx', price: null }

// Every swap handed to the wallet: the least it can pay out, read from the route bytes (quoted out less 100 bps).
function watch(wallet) {
  const floors = []
  const real = wallet.signTransactions.bind(wallet)
  wallet.signTransactions = (txs) => {
    for (const t of txs) {
      const m = getCompiledTransactionMessageDecoder().decode(t.messageBytes)
      const route = m.instructions.find((i) => i.data?.[0] === 0xe5)
      const out = new DataView(Uint8Array.from(route.data).buffer).getBigUint64(24, true)
      floors.push((out * 9_900n) / 10_000n)
    }
    return real(txs)
  }
  return floors
}

async function sale(tweak = () => {}) {
  const ctx = await setup({
    worldTweaks: (w) => {
      w.hold[w.mintOf('aapl')] = 200_000_000n
      tweak(w)
    },
  })
  const { quoteSale, sellToken } = await load(ctx, 'features/sell/util/sell.ts')
  const floors = watch(ctx.wallet)
  const q = await quoteSale(ctx.wallet.account.address, ctx.world.mintOf('aapl'), REF, { kind: 'percent', percent: 50 }, ctx.wallet)
  return { ctx, floors, q, sell: () => sellToken(q, ctx.wallet) }
}

test('sale: a 1.5% drop after the review never reaches the wallet under the minimum shown', async () => {
  const { ctx, floors, q, sell } = await sale()
  ctx.world.movePrice('aapl', 0.985)
  await assert.rejects(sell(), /^Error: The price moved since you looked|price moved since you looked/)
  assert.deepEqual(floors.filter((f) => f < q.minOut), [])
  assert.equal(floors.length, 0)
})

test('sale: a 0.5% drop keeps the signed minimum at the one shown', async () => {
  const { ctx, floors, q, sell } = await sale()
  ctx.world.movePrice('aapl', 0.995)
  await sell()
  assert.deepEqual(floors, [q.minOut])
})

test('sale: a threshold claimed equal to the full amount changes nothing on screen', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.hold[w.mintOf('aapl')] = 200_000_000n) })
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const res = await real(url, init)
    if (!String(url).includes('/quote')) return res
    const body = await res.json()
    return new Response(JSON.stringify({ ...body, otherAmountThreshold: body.outAmount }), { status: res.status })
  }
  const { quoteSale } = await load(ctx, 'features/sell/util/sell.ts')
  const q = await quoteSale(ctx.wallet.account.address, ctx.world.mintOf('aapl'), REF, { kind: 'percent', percent: 50 }, ctx.wallet)
  assert.equal(q.minOut, (q.outAmount * 9_900n) / 10_000n)
})

test('basket: every leg signs exactly the minimum its review showed', async () => {
  const ctx = await setup()
  const floors = watch(ctx.wallet)
  const q = await quote(ctx)
  for (const l of q.legs) ctx.world.movePrice(l.assetId, 0.995)
  await ctx.app.buy.buyBasket(q, ctx.wallet)
  assert.deepEqual(floors, q.legs.map((l) => l.minOut))
})

test('single buy: a 1.5% drop after the review is refused before the wallet, a 0.5% drop signs the minimum shown', async () => {
  for (const [factor, signs] of [[0.985, 0], [0.995, 1]]) {
    const ctx = await setup()
    const floors = watch(ctx.wallet)
    const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
    const q = await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address)
    ctx.world.movePrice('aapl', factor)
    const done = executeBuy(ctx.wallet, ctx.wallet.account.address, q)
    if (signs) await done
    else await assert.rejects(done, /would fail on chain/)
    assert.deepEqual(floors, signs ? [BigInt(q.minOut)] : [])
  }
})

test('single buy: a quote that shows no minimum is never signed', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const q = await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address)
  await assert.rejects(executeBuy(ctx.wallet, ctx.wallet.account.address, { ...q, minOut: undefined }), /price moved/)
  assert.equal(ctx.wallet.calls.sign.length, 0)
})
