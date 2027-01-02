// The single buy holds the same two price checks as a basket leg: 5% either way of the reference, and 2% to sell straight back.
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { setup, SRC } from './harness.mjs'

const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)

async function review(tweak, reference = 100) {
  const ctx = await setup({ worldTweaks: (w) => tweak(w.mints[w.mintOf('aapl')]) })
  const { quoteBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const mint = ctx.world.mintOf('aapl')
  const asset = { company: 'aapl', mint, issuer: 'xStocks', name: 'Apple', symbol: 'AAPLx', decimals: 8, multiplier: 1, reference }
  return quoteBuy(2, 'USDC', mint, ctx.wallet.account.address, asset)
}

test('single buy: a price more than 5% below the reference is refused, as one above it is', async () => {
  assert.ok((await review(() => {})).cost)
  await assert.rejects(review(() => {}, 120), /below the reference price/)
  await assert.rejects(review(() => {}, 90), /above the reference price/)
})

test('single buy: a stock that loses more than 2% sold straight back is not offered, nor one with no way back', async () => {
  const keeps = (share) => (m) => void (m.sellRate = (1 / m.rate) * share)
  assert.ok((await review(keeps(0.981))).cost)
  await assert.rejects(review(keeps(0.97)), /lose 3\.0%, over the 2% limit/)
  const ctx = await setup()
  const { quoteBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const mint = ctx.world.mintOf('aapl')
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) =>
    String(url).includes('inputMint=' + mint) ? new Response(JSON.stringify({ error: 'No routes found' }), { status: 400 }) : real(url, init)
  await assert.rejects(quoteBuy(2, 'USDC', mint, ctx.wallet.account.address), /no route to sell this stock back/)
})
