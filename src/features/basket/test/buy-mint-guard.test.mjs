// A quote is for one token. An asset snapshot for another mint (a refreshed shelf flipped to another issuer) must never value it:
// that read 8 decimals as 6 and showed "9880.1% above the reference price". Run: node --test src/features/basket/test/buy-mint-guard.test.mjs
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { MINT, setup, SRC } from './harness.mjs'

const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const APPLE = { company: 'aapl', mint: MINT('aapl'), issuer: 'xStocks', name: 'Apple', symbol: 'AAPLx', decimals: 8, multiplier: 1, reference: 100 }
const OTHER_ISSUER = [
  ['decimals flip from 8 to 6', { ...APPLE, mint: MINT('tsla'), decimals: 6 }],
  ['same decimals, different mint', { ...APPLE, mint: MINT('tsla') }],
]
const WRONG = /different token/
const untouched = (wallet) => assert.equal(wallet.calls.caps + wallet.calls.sign.length + wallet.calls.signAndSend.length, 0, 'wallet opened')

test('mint guard: the quote and the buy of the snapshot own mint go through', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const owner = ctx.wallet.account.address
  const q = await quoteBuy(2, 'USDC', APPLE.mint, owner, APPLE)
  assert.ok(await executeBuy(ctx.wallet, owner, q, APPLE))
})

for (const [name, asset] of OTHER_ISSUER) {
  test('mint guard: a quote for another issuer token than the snapshot is refused when quoted, wallet untouched, ' + name, async () => {
    const ctx = await setup()
    const { quoteBuy } = await load(ctx, 'features/shelf/util/buy.ts')
    await assert.rejects(quoteBuy(2, 'USDC', APPLE.mint, ctx.wallet.account.address, asset), WRONG)
    untouched(ctx.wallet)
  })

  test('mint guard: a quote for another issuer token than the snapshot is refused when bought, wallet untouched, ' + name, async () => {
    const ctx = await setup()
    const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
    const owner = ctx.wallet.account.address
    const q = await quoteBuy(2, 'USDC', APPLE.mint, owner)
    await assert.rejects(executeBuy(ctx.wallet, owner, q, asset), WRONG)
    untouched(ctx.wallet)
  })
}
