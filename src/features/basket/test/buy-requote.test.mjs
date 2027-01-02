// A pool that moves between the quote and the check fails the simulation. The review asks once more with a whole new quote, then says so.
// Run: node --test src/features/basket/test/buy-requote.test.mjs
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { MINT, setup, SRC } from './harness.mjs'

const APPLE = { company: 'aapl', mint: MINT('aapl'), issuer: 'xStocks', name: 'Apple', symbol: 'AAPLx', decimals: 8, multiplier: 1, reference: 100 }
const sims = (ctx) => ctx.world.calls.filter((c) => c.name === 'simulateTransaction').length

// Fails the first `times` simulations of the Apple swap.
async function failing(times) {
  const ctx = await setup()
  const { quoteBuy, executeBuy } = await import(pathToFileURL(path.join(SRC, 'features/shelf/util/buy.ts')).href + '?gen=' + ctx.app.gen)
  ctx.world.cfg('aapl').simErr = { InstructionError: [3, { Custom: 6001 }] }
  ctx.world.onCall = (c) => {
    if (c.name === 'simulateTransaction' && c.n > times) ctx.world.cfg('aapl').simErr = undefined
  }
  const owner = ctx.wallet.account.address
  return { ctx, get: () => quoteBuy(2, 'USDC', APPLE.mint, owner, APPLE), run: (q) => executeBuy(ctx.wallet, owner, q, APPLE) }
}

test('requote: one failed simulation is answered by one new quote, which can be bought', async () => {
  const { ctx, get, run } = await failing(1)
  const q = await get()
  assert.equal(sims(ctx), 2)
  assert.ok(await run(q))
})

test('requote: a swap that keeps failing is refused after two tries, wallet untouched', async () => {
  const { ctx, get } = await failing(Infinity)
  await assert.rejects(get(), /would fail on chain right now/)
  assert.equal(sims(ctx), 2)
  assert.equal(ctx.wallet.calls.caps + ctx.wallet.calls.sign.length + ctx.wallet.calls.signAndSend.length, 0)
})

test('requote: a swap that fails once the person has approved is never swapped for a new one', async () => {
  const { ctx, get, run } = await failing(0)
  const q = await get()
  ctx.world.onCall = undefined
  ctx.world.cfg('aapl').simErr = { InstructionError: [3, { Custom: 6001 }] }
  const before = sims(ctx)
  await assert.rejects(run(q), /would fail on chain right now/)
  assert.equal(sims(ctx), before + 1)
  assert.equal(ctx.wallet.calls.sign.length + ctx.wallet.calls.signAndSend.length, 0)
})
