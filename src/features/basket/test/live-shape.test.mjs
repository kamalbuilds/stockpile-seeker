// Real /build answers of 2 January 2027 (live-builds.json) through the app's own assembly and byte check, and the faults that a too simple fake Jupiter once hid.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import * as kit from '@solana/kit'

import { clock, diskOrders, HOP_MINT, legStates, MINT, quote, RENT, retry, setup, signedRoute, SRC, USDC } from './harness.mjs'

const LIVE = JSON.parse(readFileSync(new URL('./live-builds.json', import.meta.url), 'utf8'))
const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const REF = { assetId: 'aapl', name: 'Apple', price: null, solPrice: 200, symbol: 'AAPLx' }
const HELD = 200_000_000n
const clone = (x) => JSON.parse(JSON.stringify(x))

// A node that holds the lookup tables as they are on chain.
const node = (tables) => ({
  getMultipleAccounts: (keys) => ({
    send: async () => ({
      value: keys.map((k) => tables[k] && { data: { parsed: { info: { addresses: tables[k], deactivationSlot: '18446744073709551615' }, type: 'lookupTable' }, program: 'address-lookup-table', space: 1n }, executable: false, lamports: 1n, owner: 'AddressLookupTab1e1111111111111111111111111', space: 1n }),
    }),
  }),
})
async function check(name, { bend = (b) => b, tables, hops = true } = {}) {
  const ctx = await setup()
  const { assemble } = await load(ctx, 'features/basket/util/jupiter.ts')
  const V = await load(ctx, 'features/basket/util/verify-swap.ts')
  const b = bend(clone(LIVE[name])) ?? LIVE[name]
  const { txBase64 } = assemble(b, LIVE.taker)
  return V.verifyBuySwap({
    inMint: LIVE[name].inputMint,
    micros: BigInt(LIVE[name].inAmount),
    outAmount: LIVE[name].outAmount,
    outMint: LIVE[name].outputMint,
    owner: LIVE.taker,
    routeMints: hops ? V.routeMintsOf(b) : undefined,
    rpc: node(tables ?? LIVE[name].addressesByLookupTableAddress),
    txBase64,
  })
}

for (const name of ['buy', 'buyWithSol', 'sale']) {
  test('live ' + name + ': the real answer is put together and passes the byte check, fits, and pays a small priority fee', async () => {
    const v = await check(name)
    assert.equal(v.minOut, (BigInt(LIVE[name].outAmount) * 9_900n) / 10_000n)
    assert.ok(v.priorityLamports > 0 && v.priorityLamports <= 20_000, String(v.priorityLamports))
    assert.ok(LIVE[name].routePlan.length >= 2 && LIVE[name].swapInstruction.accounts.length >= 45)
  })

  test('live ' + name + ': the same answer, bent, is refused for its own reason', async () => {
    const data = (change) => (b) => {
      const d = Buffer.from(b.swapInstruction.data, 'base64')
      const next = change(d) ?? d
      b.swapInstruction.data = next.toString('base64')
      return b
    }
    const stranger = kit.getBase58Decoder().decode(new Uint8Array(32).fill(66))
    const at = (i) => (b) => ((b.swapInstruction.accounts[i].pubkey = stranger), b)
    for (const [bend, why] of [
      [data((d) => void d.writeBigUInt64LE(d.readBigUInt64LE(8) * 2n, 8)), /spends a different amount/],
      [data((d) => void d.writeUInt16LE(50, 26)), /platform fee/],
      [data((d) => void d.writeUInt16LE(300, 24)), /slippage/],
      [at(1), /your own account/],
      [at(2), /your own account/],
      [at(7), /different account than the one it shows/],
      [(b) => ((b.otherInstructions = [{ accounts: [{ isSigner: true, isWritable: true, pubkey: LIVE.taker }], data: 'AQ==', programId: stranger }]), b), /calls a program it should not call/],
      [(b) => ((b.setupInstructions[0].accounts[2].pubkey = stranger), b), /token account for someone else/],
    ])
      await assert.rejects(check(name, { bend }), why)
    const [table, held] = Object.entries(LIVE[name].addressesByLookupTableAddress)[0]
    await assert.rejects(check(name, { tables: { ...LIVE[name].addressesByLookupTableAddress, [table]: held.toReversed() } }), /lookup table|unexpected token|wrong address|your own account|not a token program|not run by|program it should not call|unknown token account/)
  })

  test('live ' + name + ': the limits per step that Jupiter documents may follow the route, and nothing else may', async () => {
    const n = LIVE[name].routePlan.length
    const tail = (count, bytes) => (b) => {
      const d = Buffer.from(b.swapInstruction.data, 'base64')
      const head = Buffer.alloc(4)
      head.writeUInt32LE(count)
      b.swapInstruction.data = Buffer.concat([d, head, Buffer.alloc(bytes, 1)]).toString('base64')
      return b
    }
    assert.ok(await check(name, { bend: tail(n, 10 * n) }))
    for (const [count, bytes] of [[n, 10 * n + 1], [n, 10 * n - 1], [n + 1, 10 * n], [n - 1, 10 * n], [0, 0], [n + 1, 10 * (n + 1)], [0, 10 * n]]) await assert.rejects(check(name, { bend: tail(count, bytes) }), /bytes nobody asked for/, count + ' ' + bytes)
  })
}

test('live: a route through other tokens needs them named, and the app names them in a basket, a retry, a single buy and a sale', async () => {
  for (const name of ['buyWithSol', 'sale']) {
    const between = LIVE[name].routePlan.map((r) => r.swapInfo.outputMint).filter((m) => ![USDC, LIVE[name].inputMint, LIVE[name].outputMint, 'So11111111111111111111111111111111111111112'].includes(m))
    if (between.length) await assert.rejects(check(name, { hops: false }), /unexpected token/, name)
  }
  // tsla is the stock whose route passes through another token.
  const ctx = await setup({ worldTweaks: (w) => ((w.cfg('tsla').fate = 'fail'), (w.hold[w.mintOf('tsla')] = HELD)) })
  const q = await quote(ctx)
  const leg = q.legs.find((l) => l.assetId === 'tsla')
  assert.ok(leg.routeMints.includes(HOP_MINT))
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  ctx.world.cfg('tsla').fate = 'confirm'
  const again = await retry(ctx, res.order.id)
  await ctx.app.orders.settleOrder(again.order.id)
  assert.equal(legStates().tsla, 'confirmed')
  const { quoteBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  assert.ok((await quoteBuy(2, 'USDC', MINT('tsla'), ctx.wallet.account.address)).cost)
  assert.ok(await sellOf(ctx, 'tsla'))
})

const sellOf = async (ctx, id = 'aapl', portion = { kind: 'percent', percent: 50 }) => (await load(ctx, 'features/sell/util/sell.ts')).quoteSale(ctx.wallet.account.address, MINT(id), REF, portion, ctx.wallet)
const holding = (tweak) => setup({ worldTweaks: (w) => ((w.hold[w.mintOf('aapl')] = HELD), tweak?.(w)) })

// ---------- the sale signs what it showed ----------

test('sale: the minimum on the screen is the one in the signed bytes, whatever Jupiter writes next to them, and the price moving 1% down still pays it', async () => {
  for (const lie of [undefined, '100000000', '1']) {
    const ctx = await holding((w) => lie && (w.cfg('aapl').saleQuoteLies = { otherAmountThreshold: lie }))
    const q = await sellOf(ctx)
    assert.equal(q.outAmount, 100_000_000n)
    assert.equal(q.minOut, 99_000_000n)
    const asked = ctx.world.capture.quote.length
    ctx.world.cfg('aapl').priceNow = 0.99
    const { sellToken } = await load(ctx, 'features/sell/util/sell.ts')
    const order = await sellToken(q, ctx.wallet)
    assert.equal(ctx.world.capture.quote.length, asked, 'Jupiter is not asked again after the review')
    const ix = signedRoute(order.legs[0].tx)
    assert.equal((ix.out * (10_000n - ix.slip)) / 10_000n, q.minOut)
    assert.equal(ctx.wallet.calls.sign.length, 1)
  }
})

test('sale: a price that fell past the minimum shown never reaches the wallet, one unit is enough', async () => {
  for (const priceNow of [0.9899, 0.985, 0.97]) {
    const ctx = await holding()
    const q = await sellOf(ctx)
    ctx.world.cfg('aapl').priceNow = priceNow
    const { sellToken } = await load(ctx, 'features/sell/util/sell.ts')
    await assert.rejects(sellToken(q, ctx.wallet), /most often because the price moved\. Nothing was sold/)
    assert.equal(ctx.wallet.calls.sign.length, 0)
  }
  const ctx = await holding()
  const q = await sellOf(ctx)
  const { sellToken } = await load(ctx, 'features/sell/util/sell.ts')
  for (const minOut of [q.minOut + 1n, q.minOut - 1n]) await assert.rejects(sellToken({ ...q, minOut }, ctx.wallet), /not the minimum you reviewed/)
  assert.equal(ctx.wallet.calls.sign.length, 0)
})

test('sale: a simulation that credits less than the minimum is refused when it is quoted and when it is approved', async () => {
  const bad = await holding((w) => (w.cfg('aapl').sim = 'saleLowCredit'))
  await assert.rejects(sellOf(bad), /pays out less than the minimum shown/)
  const ctx = await holding()
  const q = await sellOf(ctx)
  ctx.world.cfg('aapl').sim = 'saleLowCredit'
  await assert.rejects((await load(ctx, 'features/sell/util/sell.ts')).sellToken(q, ctx.wallet), /pays out less than the minimum shown/)
  assert.equal(ctx.wallet.calls.sign.length, 0)
})

test('sale: a wallet that has a USDC account pays no rent, though Jupiter always sends the instruction to open one, and 0.000006 SOL is enough', async () => {
  const ctx = await holding((w) => (w.lamports = 6_000))
  const q = await sellOf(ctx)
  assert.deepEqual([q.feeLamports, q.rentLamports, q.newAccounts], [5090, 0, 0])
  const order = await (await load(ctx, 'features/sell/util/sell.ts')).sellToken(q, ctx.wallet)
  assert.match(order.legs[0].status, /^(signed|sent|confirmed)$/)
  const first = await holding((w) => (w.noUsdcAta = true))
  const opened = await sellOf(first)
  assert.deepEqual([opened.rentLamports, opened.newAccounts], [RENT, 1], 'the first sale does open one')
})

// ---------- a review outlives Jupiter's blockhash ----------

test('approval: a review read for a minute and a half, past the life of the blockhash Jupiter put in it, is still bought and sold', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.hold[w.mintOf('nvda')] = HELD) })
  const q = await quote(ctx)
  const s = await sellOf(ctx, 'nvda')
  const { executeBuy, quoteBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const one = await quoteBuy(2, 'USDC', MINT('msft'), ctx.wallet.account.address)
  ctx.world.height += 300
  assert.match((await (await load(ctx, 'features/sell/util/sell.ts')).sellToken(s, ctx.wallet)).legs[0].status, /^(signed|sent|confirmed)$/)
  clock.now += 90_000
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  assert.deepEqual(res.skipped, [])
  assert.ok(await executeBuy(ctx.wallet, ctx.wallet.account.address, one))
})

// ---------- the token ----------

test('token: our service names another token for a company, with a price and a pool that fit it, and it is not bought anywhere', async () => {
  // msft stands for a token that a hostile service passes off as Apple: a real route, the same price.
  const fake = { ...{}, mint: MINT('msft') }
  const ctx = await setup({ habits: [['aapl', 100]], worldTweaks: (w) => (w.shelf.aapl = { ...w.shelf.aapl, ...fake }) })
  const left = await quote(ctx)
  assert.match(left.dropped.find((d) => d.assetId === 'aapl').reason, /does not know this token as one of xStocks/)
  assert.ok(!left.legs.some((l) => l.mint === MINT('msft')) && ctx.world.capture.quote.every((x) => x.outputMint !== MINT('msft')), 'it is not even priced')
  const { executeBuy, quoteBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const owner = ctx.wallet.account.address
  const asset = { company: 'aapl', decimals: 8, issuer: 'xStocks', mint: MINT('msft'), multiplier: 1, name: 'Apple', reference: 100, symbol: 'AAPLx' }
  await assert.rejects(quoteBuy(2, 'USDC', MINT('msft'), owner, asset), /does not know this token/)
  const q = await quoteBuy(2, 'USDC', MINT('msft'), owner)
  await assert.rejects(executeBuy(ctx.wallet, owner, q, asset), /does not know this token/)
  // Put into a review, and into the retry of a real first try.
  const honest = await setup({ worldTweaks: (w) => (w.cfg('aapl').fate = 'fail') })
  const review = await quote(honest)
  const other = review.legs.find((l) => l.assetId === 'tsla')
  const res = await honest.app.buy.buyBasket({ ...review, legs: review.legs.map((l) => (l.assetId === 'aapl' ? { ...other, assetId: 'aapl', micros: l.micros } : l)) }, honest.wallet)
  assert.match(res.skipped.find((s) => s.assetId === 'aapl').reason, /does not know this token/)
  honest.world.shelf.aapl = { ...honest.world.shelf.aapl, ...fake }
  await honest.app.orders.settleOrder(res.order.id)
  await assert.rejects(retry(honest, res.order.id), /does not know this token/)
})

test('token: the second token of a company is tried when the first fails a check here, and a retry goes back to the one it was for', async () => {
  const second = (w, over = {}) => ({ decimals: 8, issuer: 'Ondo Finance', mint: MINT('tsla'), multiplier: 1, price: 100, priceImpactPct: null, roundTripPct: 0.5, symbol: 'AAPLon', ...over })
  const ctx = await setup({ habits: [['aapl', 100]], worldTweaks: (w) => ((w.cfg('aapl').impact = '0.02'), (w.shelf.aapl.others = [second(w)]), (w.cfg('tsla').fate = 'fail')) })
  const q = await quote(ctx)
  assert.deepEqual(q.legs.map((l) => [l.assetId, l.issuer, l.mint]), [['aapl', 'Ondo Finance', MINT('tsla')]])
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  ctx.world.cfg('tsla').fate = 'confirm'
  const [order] = ctx.app.orders.getOrders()
  const review = await ctx.app.buy.quoteRetry(order, ['aapl'], ctx.wallet)
  assert.deepEqual([review.legs[0].mint, review.legs[0].mintChanged], [MINT('tsla'), undefined])
  // None passes: the reason is the first one's, and the leg goes.
  const none = await setup({ habits: [['aapl', 100], ['nflx', 100]], worldTweaks: (w) => ((w.cfg('aapl').impact = '0.02'), (w.shelf.aapl.others = [second(w, { mint: MINT('nvda') })])) })
  assert.match((await quote(none)).dropped.find((d) => d.assetId === 'aapl').reason, /would move the price 2\.00%/)
  assert.deepEqual(diskOrders(), [])
})

// ---------- a pool that moved between the price and the proof ----------

test('review: a swap that fails on chain as it is built is priced once more, in a basket, a retry and a sale, and never twice more', async () => {
  const flaky = (ctx, id, times) => {
    const cfg = ctx.world.cfg(id)
    cfg.simErr = { InstructionError: [5, { Custom: 6023 }] }
    ctx.world.onCall = (c) => {
      if (c.name === 'build' && c.url.includes(MINT(id)) && times-- <= 0) cfg.simErr = null
    }
  }
  const ctx = await setup({ worldTweaks: (w) => ((w.hold[w.mintOf('nvda')] = HELD), (w.cfg('aapl').fate = 'fail')) })
  flaky(ctx, 'aapl', 1)
  const q = await quote(ctx)
  assert.deepEqual(q.dropped, [])
  assert.equal(ctx.world.capture.quote.length, 4, 'three legs and one second try')
  flaky(ctx, 'nvda', 1)
  assert.ok((await sellOf(ctx, 'nvda')).minOut > 0n)
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  flaky(ctx, 'aapl', 1)
  assert.equal((await ctx.app.buy.quoteRetry(ctx.app.orders.getOrders()[0], ['aapl'], ctx.wallet)).legs.length, 1)
  flaky(ctx, 'nvda', 2)
  await assert.rejects(sellOf(ctx, 'nvda'), /would fail on chain right now/)
  const other = await setup()
  flaky(other, 'aapl', 2)
  assert.match((await quote(other)).dropped.find((d) => d.assetId === 'aapl').reason, /would fail on chain right now/)
})
