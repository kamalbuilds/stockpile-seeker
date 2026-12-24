// Ruling 7.11: many builds go through the engine's own verifyBuySwap and checkGroundTruth with nothing signed, and the honest ones are
// not refused. The world is the fake chain of the harness, wallets that hold wrapped SOL included. Counts by refusal reason are printed.
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'

import { ataOf, SRC, setup } from './harness.mjs'

const TOKEN22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)

async function build(asset, micros, { existing, wsol }) {
  const ctx = await setup({
    worldTweaks: (w) => {
      const c = w.cfg(asset)
      if (wsol === 'held') c.wsol = true
      if (wsol === 'closed') Object.assign(c, { wsol: true, sim: 'wsolClosed' })
      if (wsol === 'spent') Object.assign(c, { wsol: true, sim: 'wsolSpent' })
    },
  })
  const { world } = ctx
  const owner = ctx.wallet.account.address
  const mint = world.mintOf(asset)
  if (existing) {
    world.cfg(asset).creates = false
    world.existing.add(await ataOf(owner, TOKEN22, mint))
  }
  const [{ verifyBuySwap, checkGroundTruth }, { mainnetRpc }] = await Promise.all([
    load(ctx, 'features/basket/util/verify-swap.ts'),
    load(ctx, 'features/wallet/data-access/mainnet-rpc.ts'),
  ])
  const swap = await (
    await fetch('https://lite-api.jup.ag/swap/v1/swap', {
      method: 'POST',
      body: JSON.stringify({ quoteResponse: { outputMint: mint, inAmount: String(micros), outAmount: String(micros) }, userPublicKey: owner }),
    })
  ).json()
  const x = { txBase64: swap.swapTransaction, owner, outMint: mint, micros, outAmount: String(micros), rpc: mainnetRpc }
  try {
    const got = await checkGroundTruth(x, await verifyBuySwap(x))
    assert.equal(got.received, BigInt(micros))
    return { ctx, refused: null }
  } catch (e) {
    if (e.constructor.name !== 'SwapVerifyError' && e.constructor.name !== 'SimulationFailed') throw e
    return { ctx, refused: e.message }
  }
}

test('7.11: 72 honest builds, unsigned, wallets with wrapped SOL held or closed included: at most 5% refused, counts by reason', async () => {
  const reasons = new Map()
  let builds = 0
  for (const asset of ['nflx', 'aapl', 'tsla'])
    for (const micros of [1_000_000, 2_000_000, 3_500_000, 5_000_000])
      for (const existing of [false, true])
        for (const wsol of ['none', 'held', 'closed']) {
          const { ctx, refused } = await build(asset, micros, { existing, wsol })
          builds++
          assert.equal(ctx.wallet.calls.sign.length + ctx.wallet.calls.signAndSend.length, 0, 'nothing was put in front of the wallet')
          if (refused) reasons.set(refused, (reasons.get(refused) ?? 0) + 1)
        }
  const refused = [...reasons.values()].reduce((a, b) => a + b, 0)
  console.log('7.11 honest builds: ' + builds + ', refused: ' + refused + ', by reason: ' + JSON.stringify([...reasons]))
  assert.ok(builds >= 40)
  assert.ok(refused * 20 <= builds, 'refused ' + refused + ' of ' + builds + ' by ' + JSON.stringify([...reasons]))
})

test('7.11: the same matrix catches a swap that spends the wrapped SOL the wallet already held', async () => {
  let refusedCount = 0
  for (const asset of ['nflx', 'aapl', 'tsla'])
    for (const existing of [false, true]) {
      const { refused } = await build(asset, 2_000_000, { existing, wsol: 'spent' })
      assert.match(refused, /spends wrapped SOL you already held/)
      refusedCount++
    }
  assert.equal(refusedCount, 6)
})
