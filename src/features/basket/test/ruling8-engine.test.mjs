// Engine checks for the third ruling set that the attack file does not make: single buy limits, a node that lags, a wallet that is short, an
// approval that is never answered, never-reached legs, possible matches, rent and account races. Run: node --test src/features/basket/test/ruling8-engine.test.mjs
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import * as kit from '@solana/kit'

import { ataOf, clock, diskOrders, legStates, MINT, quote, RENT, restart, setup, SRC, submit, tick, until, USDC, retry } from './harness.mjs'
import { disk } from './mmkv-double.mjs'

const SIGN = (max = 10) => ({ max_transactions_per_request: max, features: ['solana:signTransactions'] })
const SEND = (max = 10) => ({ max_transactions_per_request: max, features: ['solana:signAndSendTransaction'] })
const ONE = [['aapl', 100]]
const TWO = [['nflx', 200], ['aapl', 150]]
const DAY = 86_400_000
const APPLE = { company: 'aapl', mint: MINT('aapl'), issuer: 'xStocks', name: 'Apple', symbol: 'AAPLx', decimals: 8, multiplier: 1, reference: 100 }
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'


const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const shelf = (ctx) => load(ctx, 'features/shelf/util/buy.ts')
const engine = (ctx) => load(ctx, 'features/basket/util/order.ts')
const leg = (id) => diskOrders().flatMap((o) => o.legs).find((l) => l.assetId === id)
const landings = (ctx, id) => [...ctx.world.landed.values()].filter((l) => l.id === id && !l.err).length
const reply = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
const calls = (ctx, name) => ctx.world.calls.filter((c) => c.name === name).length

function lie(method, change) {
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const req = init?.body ? JSON.parse(init.body) : {}
    const res = await real(url, init)
    if (req.method !== method) return res
    const body = await res.json()
    return reply(change(body, req.params) ?? body)
  }
}

const single = async (ctx) => {
  const { quoteBuy, executeBuy } = await shelf(ctx)
  const owner = ctx.wallet.account.address
  const get = () => quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), owner)
  return { get, run: (q) => executeBuy(ctx.wallet, owner, q, APPLE), owner }
}

// ---------- single buy: price impact and quote age ----------

test('single buy: a price impact of 1.01% is refused before the wallet opens, 1% exactly is bought', async () => {
  const ctx = await setup()
  const { get, run } = await single(ctx)
  ctx.world.cfg('aapl').impact = '0.0101'
  await assert.rejects(get().then(run), /over the 1% limit, so nothing was bought/)
  assert.equal(ctx.wallet.calls.sign.length, 0)
  ctx.world.cfg('aapl').impact = '0.01'
  assert.ok(await run(await get()))
  assert.equal(ctx.wallet.calls.sign.length, 1)
})

test('single buy: a quote 120 seconds old is bought, 121 seconds old is refused, and one with no time is refused', async () => {
  const ctx = await setup()
  const { get, run } = await single(ctx)
  const old = await get()
  clock.now += 121_000
  await assert.rejects(run(old), /out of date/)
  await assert.rejects(run({ ...(await get()), at: undefined }), /out of date/)
  assert.equal(ctx.wallet.calls.sign.length, 0)
  const q = await get()
  clock.now += 120_000
  assert.ok(await run(q))
})

// ---------- a node that is behind, a wallet that is short ----------

test('lag: a node that answers -32016 twice and then catches up does not stop the quote', async () => {
  const ctx = await setup()
  const { get } = await single(ctx)
  ctx.world.lagSlot = 0
  ctx.world.onCall = (c) => {
    if (c.name === 'simulateTransaction' && c.n === 3) ctx.world.lagSlot = undefined
  }
  assert.ok(await get())
  assert.equal(calls(ctx, 'simulateTransaction'), 3)
})

test('lag: a node that is always behind is asked 4 times, then the buy says the network is behind and the wallet stays closed', async () => {
  const ctx = await setup()
  const { get, run } = await single(ctx)
  ctx.world.lagSlot = 0
  await assert.rejects(get().then(run), /network is behind right now, so nothing was checked or signed/)
  assert.deepEqual([calls(ctx, 'simulateTransaction'), ctx.wallet.calls.sign.length], [4, 0])
})

for (const [held, shown] of [[1_000_000, '1'], [1_999_999, '1.999999']])
  test('short wallet: ' + shown + ' USDC for a 2 dollar buy is refused with both numbers, before any simulation', async () => {
    const ctx = await setup()
    const { get } = await single(ctx)
    ctx.world.usdc = held
    await assert.rejects(get(), new RegExp('Not enough USDC: this needs 2 USDC and your wallet holds ' + shown.replace('.', '\\.') + ' USDC\\.'))
    assert.equal(calls(ctx, 'simulateTransaction'), 0)
  })

test('short wallet: no SOL for the network fee and the new stock account is refused before any simulation, and 1 USDC less than needed is the only other refusal', async () => {
  const ctx = await setup()
  const { get } = await single(ctx)
  ctx.world.lamports = 2_044_369
  await assert.rejects(get(), /Not enough SOL for the network fee and new accounts: this needs 0\.00204437 SOL and your wallet holds 0\.002044369 SOL/)
  assert.equal(calls(ctx, 'simulateTransaction'), 0)
  ctx.world.lamports = 2_044_370
  await get().catch((e) => assert.doesNotMatch(e.message, /Not enough/))
  ctx.world.lamports = 5_000_000_000
  ctx.world.usdc = 2_000_000
  assert.ok(await get())
})

// ---------- rent and the accounts that change under the check ----------

test('rent: a quote with account rent of 0.01 SOL is allowed, one lamport more is refused, a Token-2022 sized rent is quoted as it is', async () => {
  const ctx = await setup()
  const { get } = await single(ctx)
  ctx.world.rent = 754_475
  assert.equal((await get()).cost.rentLamports, 754_475)
  ctx.world.rent = 10_000_000
  assert.ok(await get())
  ctx.world.rent = 10_000_001
  await assert.rejects(get(), /one new account would cost 10000001 lamports of rent, over the 10000000 limit/)
})

test('account race: accounts that change once between the reads are checked again and pass, accounts that never settle are refused', async () => {
  const ctx = await setup()
  const { get } = await single(ctx)
  let n = 0
  lie('getMultipleAccounts', (body) => void (n++ === 1 && (body.result.value[0].lamports += 1)))
  assert.ok(await get())
  assert.ok(n >= 4, 'the accounts were read ' + n + ' times')
  const ctx2 = await setup()
  const again = await single(ctx2)
  let m = 0
  lie('getMultipleAccounts', (body) => void (body.result.value[0].lamports += ++m))
  await assert.rejects(again.get(), /kept changing while it was checked/)
  assert.equal(calls(ctx2, 'simulateTransaction'), 3)
  const ctx3 = await setup()
  const opened = await single(ctx3)
  let k = 0
  lie('getMultipleAccounts', (body) => void (k++ === 1 && body.result.value[1] === null && (body.result.value[1] = { ...body.result.value[0] })))
  assert.ok(await opened.get())
  assert.ok(k >= 4, 'the account to be opened appeared after the first read, so the accounts were read ' + k + ' times')
})

test('account race: an account that is not the wallet\'s and not one to be opened changes on every read and the quote still passes', async () => {
  const ctx = await setup()
  ctx.world.cfg('aapl').pool = true
  const { get } = await single(ctx)
  let n = 0
  lie('getMultipleAccounts', (body) => {
    // The lookup table of the route is read through the same method.
    if (body.result.value.some((a) => a?.data?.parsed)) return
    const pool = body.result.value.find((a) => a && a.lamports === RENT && a.owner === '11111111111111111111111111111111')
    assert.ok(pool, 'the pool account is among the accounts read')
    pool.lamports += ++n
  })
  assert.ok(await get())
  assert.ok(n >= 2, 'the accounts were read ' + n + ' times, the pool account changed each time')
})

test('slots: a node whose slot is far past its block height, and a rent that is not the default, still buy and confirm one basket once', async () => {
  const ctx = await setup({ habits: TWO, worldTweaks: (w) => ((w.slotOffset = 250_000_000), (w.rent = 1_461_600)) })
  const q = await quote(ctx)
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed' })
  assert.deepEqual([landings(ctx, 'nflx'), landings(ctx, 'aapl')], [1, 1])
})

// ---------- a leg that never reached the wallet ----------

test('retry: a leg the wallet never saw is quoted fresh and is not held to 95% of the old output', async () => {
  const ctx = await setup({ habits: TWO, wallet: { caps: SIGN(1), behaviour: (txs, { request }) => (request === 2 ? 'decline' : 'sign') } })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  assert.deepEqual(legStates(), { nflx: 'sent', aapl: 'failed' })
  await ctx.app.orders.settleOrder(res.order.id)
  ctx.world.cfg('aapl').rate = 0.94
  ctx.world.shelf.aapl.reference = 106
  ctx.wallet.behaviour = () => 'sign'
  await retry(ctx, res.order.id, ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.deepEqual([landings(ctx, 'nflx'), landings(ctx, 'aapl')], [1, 1])
})

test('retry review: a leg the wallet did see is shown at today\'s price, 6% worse, and buys from that review', async () => {
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => (w.cfg('aapl').fate = 'fail') })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(leg('aapl').status, 'failed')
  ctx.world.cfg('aapl').fate = 'confirm'
  ctx.world.cfg('aapl').rate = 0.94
  ctx.world.shelf.aapl.reference = 106
  const was = BigInt(leg('aapl').outAmount)
  const order = ctx.app.orders.getOrders().find((o) => o.id === res.order.id)
  const reviewed = await ctx.app.buy.quoteRetry(order, ['aapl'], ctx.wallet)
  assert.ok(BigInt(reviewed.legs[0].outAmount) * 100n < was * 95n, 'the review shows fewer than 95% of the shares first signed for')
  assert.equal(landings(ctx, 'aapl'), 0)
  await ctx.app.buy.retryLegs(res.order.id, ctx.wallet, reviewed)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(landings(ctx, 'aapl'), 1)
})

// ---------- an approval that is never answered ----------

test('approval time: a sign-only wallet that answers after the time is over sends nothing, and Retry then buys once', async () => {
  let answer
  const wait = new Promise((r) => (answer = r))
  const ctx = await setup({ habits: ONE, wallet: { behaviour: () => ({ wait }) } })
  const buy = ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await until(() => ctx.wallet.calls.sign.length === 1, 'wallet open')
  clock.now += DAY
  ctx.world.height += 200_000
  await tick(20)
  const res = await buy
  assert.match(res.order.legs[0].error, /approval time ran out/)
  answer()
  await tick(10)
  assert.deepEqual([ctx.world.sent.length, leg('aapl').status, leg('aapl').signature], [0, 'failed', ''])
  ctx.wallet.behaviour = () => 'sign'
  const again = await retry(ctx, res.order.id, ctx.wallet)
  await ctx.app.orders.settleOrder(again.order.id)
  assert.equal(landings(ctx, 'aapl'), 1)
})

test('approval time: a sign-and-send wallet that never answers leaves the leg unknown, never failed, and its late purchase is found', async () => {
  let answer
  const wait = new Promise((r) => (answer = r))
  const ctx = await setup({ habits: ONE, wallet: { caps: SEND(), behaviour: () => ({ wait }) } })
  ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch(() => {})
  await until(() => ctx.wallet.calls.signAndSend.length === 1, 'wallet open')
  clock.now += DAY
  await tick(20)
  assert.notEqual(leg('aapl').status, 'failed')
  const { isIntent } = await engine(ctx)
  assert.ok(isIntent(leg('aapl')), 'the leg is not recorded as an unsent purchase: ' + JSON.stringify(leg('aapl').status))
  answer()
  await until(() => landings(ctx, 'aapl') === 1, 'the late purchase lands')
})


const shelfLegs = () => JSON.parse(disk.get('shelf-buys:orders') ?? '[]').flatMap((o) => o.legs)
const wallClock = (ctx) => {
  clock.now += DAY
  ctx.world.height += 200_000
}

test('approval time: a single buy with a sign-only wallet that answers after the time is over is refused, nothing is sent, and the stock can be bought at once', async () => {
  let answer
  const wait = new Promise((r) => (answer = r))
  const ctx = await setup({ wallet: { behaviour: () => ({ wait }) } })
  const { get, run } = await single(ctx)
  let err
  run(await get()).catch((e) => (err = e))
  await until(() => ctx.wallet.calls.sign.length === 1, 'wallet open')
  wallClock(ctx)
  await until(() => err, 'the approval time ran out')
  assert.match(err.message, /approval time ran out.*Nothing was sent/)
  answer()
  await tick(10)
  assert.deepEqual([ctx.world.sent.length, landings(ctx, 'aapl'), shelfLegs().length], [0, 0, 0])
  ctx.wallet.behaviour = () => 'sign'
  const { confirmSignature } = await shelf(ctx)
  assert.equal(await confirmSignature(await run(await get())), 'confirmed')
  assert.equal(landings(ctx, 'aapl'), 1)
})

test('approval time: a single buy with a sign-and-send wallet that never answers stays unknown, holds the stock, and its late purchase is found', async () => {
  let answer
  const wait = new Promise((r) => (answer = r))
  const ctx = await setup()
  const { quoteBuy, executeBuy } = await shelf(ctx)
  const owner = ctx.wallet.account.address
  const wallet = {
    chain: 'solana:mainnet',
    account: ctx.wallet.account,
    signAndSendTransaction: async ([tx]) => {
      await wait
      const signed = await kit.signTransaction([ctx.wallet.signer.keyPair], tx)
      await submit(ctx.world, kit.getBase64EncodedWireTransaction(signed))
      return [Uint8Array.from(kit.getBase58Encoder().encode(kit.getSignatureFromTransaction(signed)))]
    },
  }
  const buy = async () => executeBuy(wallet, owner, await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), owner, APPLE), APPLE)
  let err
  buy().catch((e) => (err = e))
  await until(() => shelfLegs().length === 1, 'the purchase is saved before the wallet answers')
  clock.now += DAY
  await until(() => err, 'the approval time ran out')
  assert.match(err.message, /approval time ran out.*Check your wallet before buying again/)
  const { isIntent } = await engine(ctx)
  assert.deepEqual([shelfLegs()[0].status, shelfLegs()[0].signature, isIntent(shelfLegs()[0])], ['sent', '', true])
  await assert.rejects(buy(), /still being confirmed/)
  answer()
  await until(() => landings(ctx, 'aapl') === 1, 'the late purchase lands')
})

test('approval time: a sale whose wallet answers after the time is over sends nothing and sells nothing', async () => {
  let answer
  const wait = new Promise((r) => (answer = r))
  const STOCK = 200_000_000n
  const ctx = await setup({ wallet: { behaviour: () => ({ wait }) }, worldTweaks: (w) => (w.hold[w.mintOf('aapl')] = STOCK) })
  const mint = ctx.world.mintOf('aapl')
  const owner = ctx.wallet.account.address
  const sell = await load(ctx, 'features/sell/util/sell.ts')
  const q = await sell.quoteSale(owner, mint, { assetId: null, name: 'Apple', symbol: 'AAPLx', price: null }, { kind: 'percent', percent: 50 }, ctx.wallet)
  let err
  sell.sellToken(q, ctx.wallet).catch((e) => (err = e))
  await until(() => ctx.wallet.calls.sign.length === 1, 'wallet open')
  wallClock(ctx)
  await until(() => err, 'the approval time ran out')
  assert.match(err.message, /Nothing was signed, so nothing was sold/)
  answer()
  await tick(10)
  const saved = JSON.parse(disk.get('sells:orders') ?? '[]').flatMap((o) => o.legs)
  assert.deepEqual([ctx.world.sent.length, ctx.world.hold[mint], saved.map((l) => l.signature)], [0, STOCK, ['']])
})

// ---------- possible matches ----------

async function unknownLeg() {
  let held
  const ctx = await setup({ habits: ONE, wallet: { caps: SEND(), behaviour: (txs) => ((held = txs[0]), 'hang') } })
  ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch(() => {})
  await until(() => held, 'wallet open')
  await restart(ctx)
  const eng = await engine(ctx)
  const id = diskOrders()[0].id
  const o = ctx.app.orders
  return { ctx, id, eng, store: o.orderStore, chain: o.chain, mint: ctx.world.mintOf('aapl') }
}

async function ledger(ctx, mint, rows) {
  const owner = ctx.wallet.account.address
  const ata = await ataOf(owner, TOKEN22, mint)
  lie('getSignaturesForAddress', (body, [address]) => {
    if (address !== ata) return
    body.result = rows.map((r) => ({ signature: r.sig, slot: r.slot, err: null, memo: null, blockTime: Math.floor(clock.now / 1000), confirmationStatus: 'finalized' }))
  })
  const bal = (m, amount) => ({ accountIndex: 1, mint: m, owner, programId: m === USDC ? TOKEN : TOKEN22, uiTokenAmount: { amount: String(amount), decimals: 6, uiAmount: null, uiAmountString: '0' } })
  lie('getTransaction', (body, [sig, config]) => {
    const r = rows.find((x) => x.sig === sig)
    if (!r) return
    if ((r.version ?? 0) > (config.maxSupportedTransactionVersion ?? -1))
      return { jsonrpc: '2.0', id: body.id, error: { code: -32015, message: 'Transaction version (' + r.version + ') is not supported by the requesting client' } }
    body.result = {
      slot: r.slot, blockTime: null, version: r.version ?? 0,
      transaction: { signatures: [sig], message: { accountKeys: [owner], header: {}, instructions: [], recentBlockhash: '' } },
      meta: {
        err: null, fee: 5000, innerInstructions: [], logMessages: [], rewards: [], preBalances: [5_000_000_000], postBalances: [4_999_995_000],
        preTokenBalances: [bal(mint, 0), bal(USDC, 1_000_000_000)], postTokenBalances: [bal(mint, r.gained), bal(USDC, 1_000_000_000 - r.gained)],
      },
    }
  })
}

test('possible matches: a version 2 transaction the node cannot read is one of the matches, holds the week, and can be chosen', async () => {
  const { ctx, id, eng, store, chain, mint } = await unknownLeg()
  await ledger(ctx, mint, [{ sig: 'v2tx', slot: ctx.world.height, gained: 5_000_000, version: 2 }, { sig: 'v0tx', slot: ctx.world.height, gained: 5_000_000 }])
  assert.equal(await eng.resolveUnknown(store, chain, id, 'aapl', false), 'ambiguous')
  assert.deepEqual([...leg('aapl').candidates].sort(), ['v0tx', 'v2tx'])
  assert.ok(eng.inFlight(leg('aapl')))
  assert.ok(eng.lockedAssets(diskOrders(), diskOrders()[0].week, diskOrders()[0].owner).has('aapl'))
  eng.pickMatch(store, id, 'aapl', 'v2tx')
  assert.deepEqual([leg('aapl').signature, leg('aapl').status, leg('aapl').candidates], ['v2tx', 'sent', undefined])
})

test('possible matches: "none of these" remembers them, they are never offered again, and the week opens after a day', async () => {
  const { ctx, id, eng, store, chain, mint } = await unknownLeg()
  await ledger(ctx, mint, [{ sig: 'v2tx', slot: ctx.world.height, gained: 5_000_000, version: 2 }, { sig: 'v0tx', slot: ctx.world.height, gained: 5_000_000 }])
  await eng.resolveUnknown(store, chain, id, 'aapl', false)
  eng.declineMatches(store, id, 'aapl')
  assert.deepEqual([leg('aapl').candidates, [...leg('aapl').declined].sort(), leg('aapl').prevSignatures], [undefined, ['v0tx', 'v2tx'], []])
  assert.equal(await eng.resolveUnknown(store, chain, id, 'aapl', false), 'waiting', 'the same two are not offered again')
  clock.now += DAY
  assert.equal(await eng.resolveUnknown(store, chain, id, 'aapl', true), 'released')
  assert.equal(leg('aapl').status, 'failed')
  await assert.rejects(async () => eng.pickMatch(store, id, 'aapl', 'v2tx'), /not one of the possible matches/)
  assert.throws(() => eng.declineMatches(store, id, 'aapl'), /No possible matches/)
})

test('retry: an expired leg is offered only when the read that offers it was clean, so a node that was behind once offers nothing', async () => {
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => { w.cfg('aapl').fate = 'drop'; w.freshValidFor = 0 } })
  ctx.world.onCall = (c) => { if (c.name === 'getEpochInfo' && c.n === 1) ctx.world.height = 1001 }
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  ctx.world.onCall = undefined
  assert.equal(leg('aapl').status, 'expired')
  const eng = await engine(ctx)
  const { orderStore, chain } = ctx.app.orders
  assert.deepEqual((await eng.retryableLegs(orderStore, chain, res.order.id)).map((l) => l.assetId), ['aapl'], 'a clean read offers the leg')
  let k = 0
  lie('getSignatureStatuses', ({ result }) => void (k++ === 0 && ((result.context.slot = 1), (result.value = [null]))))
  assert.deepEqual(await eng.retryableLegs(orderStore, chain, res.order.id), [], 'a read that was behind offers nothing')
  assert.ok(k >= 2, 'the leg was read again after the behind read: ' + k)
})

test('possible matches: a released leg that finds two matches holds the week again and is not offered Retry', async () => {
  const { ctx, id, eng, store, chain, mint } = await unknownLeg()
  await ledger(ctx, mint, [{ sig: 'v2tx', slot: ctx.world.height, gained: 5_000_000, version: 2 }, { sig: 'v0tx', slot: ctx.world.height, gained: 5_000_000 }])
  await eng.resolveUnknown(store, chain, id, 'aapl', false)
  eng.declineMatches(store, id, 'aapl')
  clock.now += DAY
  assert.equal(await eng.resolveUnknown(store, chain, id, 'aapl', true), 'released')
  assert.equal(leg('aapl').status, 'failed')
  assert.deepEqual((await eng.retryableLegs(store, chain, id)).map((l) => l.assetId), ['aapl'], 'nothing new in the history: Retry is offered')
  await ledger(ctx, mint, [{ sig: 'a1tx', slot: ctx.world.height, gained: 5_000_000 }, { sig: 'a2tx', slot: ctx.world.height, gained: 5_000_000 }])
  assert.deepEqual(await eng.retryableLegs(store, chain, id), [], 'two new possible matches: no Retry')
  assert.deepEqual([...leg('aapl').candidates].sort(), ['a1tx', 'a2tx'])
  assert.equal(leg('aapl').status, 'failed')
  assert.ok(eng.lockedAssets(diskOrders(), diskOrders()[0].week, diskOrders()[0].owner).has('aapl'))
})
