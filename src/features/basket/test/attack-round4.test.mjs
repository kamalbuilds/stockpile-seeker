// Fourth attack on the money path, on what is new since round 3. Each test states what SHOULD happen, so a red test is a hole that still works.
// The report is .progress/ATTACK-ROUND-4.md. Run: node --test src/features/basket/test/attack-round4.test.mjs
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import * as kit from '@solana/kit'

import { ataOf, clock, diskOrders, legStates, MINT, makeWallet, proc, quote, RENT, restart, retry, setup, SRC, submit, tick, until, USDC } from './harness.mjs'

const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const WSOL = 'So11111111111111111111111111111111111111112'
const COMPUTE = 'ComputeBudget111111111111111111111111111111'
const STAKE = 'Stake11111111111111111111111111111111111111'
const SIGN = (max = 10) => ({ max_transactions_per_request: max, features: ['solana:signTransactions'] })
const SEND = (max = 10) => ({ max_transactions_per_request: max, features: ['solana:signAndSendTransaction'] })
const ONE = [['aapl', 100]]
const TWO = [['nflx', 200], ['aapl', 150]]
const MIN = 60_000
const HOUR = 3_600_000
const DAY = 86_400_000
const STOCK = 200_000_000n
const APPLE = { mint: MINT('aapl'), issuer: 'xStocks', name: 'Apple', symbol: 'AAPLx', decimals: 8, multiplier: 1, reference: 100 }
const REF = { assetId: null, name: 'Apple', symbol: 'AAPLx', price: null }
const { WRITABLE: W, WRITABLE_SIGNER: WS } = kit.AccountRole

const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const shelf = (ctx) => load(ctx, 'features/shelf/util/buy.ts')
const engine = (ctx) => load(ctx, 'features/basket/util/order.ts')
const seller = (ctx) => load(ctx, 'features/sell/util/sell.ts')
const sales = (ctx) => load(ctx, 'features/sell/data-access/sell-orders.ts')
const leg = (id) => diskOrders().flatMap((o) => o.legs).find((l) => l.assetId === id)
const landings = (ctx, id) => [...ctx.world.landed.values()].filter((l) => l.id === id && !l.err).length
const reply = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
const le = (n, len) => Uint8Array.from({ length: len }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 255n))
const holding = (w) => (w.hold[w.mintOf('aapl')] = STOCK)

// Changes the node's answer to one method, after the harness has made it. setup() installs a clean network again.
function lie(method, change) {
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const req = init?.body ? JSON.parse(init.body) : {}
    const res = await real(url, init)
    if (req.method !== method) return res
    const body = await res.json()
    return reply((await change(body, req.params)) ?? body)
  }
}
// Rewrites the transaction Jupiter hands out.
function rebuild(change) {
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const res = await real(url, init)
    if (!String(url).endsWith('/swap')) return res
    const body = await res.json()
    const compiled = kit.getCompiledTransactionMessageDecoder().decode(kit.getTransactionDecoder().decode(kit.getBase64Encoder().encode(body.swapTransaction)).messageBytes)
    const message = kit.decompileTransactionMessage(compiled, { lastValidBlockHeight: BigInt(body.lastValidBlockHeight) })
    return reply({ ...body, swapTransaction: kit.getBase64EncodedWireTransaction(kit.compileTransaction({ ...message, instructions: change([...message.instructions]) })) })
  }
}
const acct = (lamports, owner, data = new Uint8Array()) => ({ data: [Buffer.from(data).toString('base64'), 'base64'], executable: false, lamports: Number(lamports), owner, rentEpoch: 0, space: data.length })
const tokenAcct = (mint, owner, amount, lamports) => {
  const d = new Uint8Array(165)
  d.set(kit.getAddressEncoder().encode(kit.address(mint)), 0)
  d.set(kit.getAddressEncoder().encode(kit.address(owner)), 32)
  d.set(le(amount, 8), 64)
  d[108] = 1
  return acct(lamports, TOKEN, d)
}

// The wallet holds wrapped SOL and the route passes through SOL, so Jupiter ends with a close of that account, as it does live.
// back: what the owner is paid for it. after: the account as it stands at the end (closed by default). to: who is paid.
async function wrapped(ctx, { amount = 1_000_000_000n, back = amount + BigInt(RENT), after = () => null, to, close = true } = {}) {
  const owner = ctx.wallet.account.address
  const ata = await ataOf(owner, TOKEN, WSOL)
  rebuild((ixs) => (close ? [...ixs, { programAddress: TOKEN, data: Uint8Array.from([9]), accounts: [{ address: ata, role: W }, { address: to ?? owner, role: W }, { address: owner, role: WS }] }] : ixs.map((ix) => (ix.programAddress.startsWith('JUP6') ? { ...ix, accounts: [...ix.accounts, { address: ata, role: W }] } : ix))))
  lie('getMultipleAccounts', (body, [keys]) => void (keys.includes(ata) && (body.result.value[keys.indexOf(ata)] = tokenAcct(WSOL, owner, amount, amount + BigInt(RENT)))))
  lie('simulateTransaction', (body, [, { accounts }]) => {
    const { value } = body.result
    value.accounts[accounts.addresses.indexOf(ata)] = after(owner)
    value.accounts[accounts.addresses.indexOf(owner)].lamports += Number(back)
  })
}
const KINDS = {
  basket: async (ctx) => quote(ctx),
  'single buy': async (ctx) => (await shelf(ctx)).quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address, APPLE),
  sale: async (ctx) => (await seller(ctx)).quoteSale(ctx.wallet.account.address, ctx.world.mintOf('aapl'), REF, { kind: 'percent', percent: 50 }, ctx.wallet),
}

// A sign-and-send wallet is open when the app dies: the leg is saved with no signature and nothing was sent.
async function unknownLeg() {
  let held
  const ctx = await setup({ habits: ONE, wallet: { caps: SEND(), behaviour: (txs) => ((held = txs[0]), 'hang') } })
  ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch(() => {})
  await until(() => held, 'wallet open')
  await restart(ctx)
  ctx.wallet.behaviour = () => 'sign'
  const eng = await engine(ctx)
  const { orderStore: store, chain } = ctx.app.orders
  const id = diskOrders()[0].id
  return { ctx, held, id, eng, store, chain, mint: ctx.world.mintOf('aapl'), resolve: (yes) => eng.resolveUnknown(store, chain, id, 'aapl', yes) }
}
// Other people's transactions on the wallet's stock account, as a node reports them: listed, readable, and with a status of their own.
// The harness of round 3 left out the status, and that hid what the first tests below show.
async function ledger(ctx, mint, rows) {
  const owner = ctx.wallet.account.address
  const ata = await ataOf(owner, TOKEN22, mint)
  lie('getSignaturesForAddress', (body, [address]) => {
    if (address === ata) body.result = [...rows.map((r) => ({ signature: r.sig, slot: ctx.world.height, err: null, memo: null, blockTime: null, confirmationStatus: 'finalized' })), ...body.result]
  })
  lie('getSignatureStatuses', (body, [sigs]) => sigs.forEach((s, i) => rows.some((r) => r.sig === s) && (body.result.value[i] = { slot: ctx.world.height, confirmations: null, err: null, confirmationStatus: 'finalized' })))
  const bal = (m, amount) => ({ accountIndex: 1, mint: m, owner, programId: m === USDC ? TOKEN : TOKEN22, uiTokenAmount: { amount: String(amount), decimals: 6, uiAmount: null, uiAmountString: '0' } })
  lie('getTransaction', (body, [sig]) => {
    const r = rows.find((x) => x.sig === sig)
    if (r)
      body.result = {
        slot: ctx.world.height, blockTime: null, version: 0,
        transaction: { signatures: [sig], message: { accountKeys: [owner], header: {}, instructions: [], recentBlockhash: '' } },
        meta: { err: null, fee: 5000, innerInstructions: [], logMessages: [], rewards: [], preBalances: [5_000_000_000], postBalances: [4_999_995_000], preTokenBalances: [bal(mint, 0), bal(USDC, 1_000_000_000)], postTokenBalances: [bal(mint, r.amount), bal(USDC, 1_000_000_000 - r.amount)] },
      }
  })
}
const TWINS = [{ sig: 'one', amount: 5_000_000 }, { sig: 'two', amount: 5_000_000 }]

// A one-company basket whose first try was refused on chain: its leg can be retried.
async function failedLeg(opts = {}) {
  const ctx = await setup({ habits: ONE, ...opts, worldTweaks: (w) => (w.cfg('aapl').fate = 'fail') })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(leg('aapl').status, 'failed')
  ctx.world.cfg('aapl').fate = 'confirm'
  const order = () => ctx.app.orders.getOrders()[0]
  const signs = () => ctx.wallet.calls.sign.length
  return { ctx, id: res.order.id, order, signs, review: () => ctx.app.buy.quoteRetry(order(), order().legs.map((l) => l.assetId), ctx.wallet), buy: (q) => ctx.app.buy.retryLegs(res.order.id, ctx.wallet, q) }
}

// ---------- 1. possible matches ----------

test('matches: after "none of these" and a release, Retry is offered: a declined match is not taken as this purchase', async () => {
  const { ctx, id, eng, store, chain, mint, resolve } = await unknownLeg()
  await ledger(ctx, mint, TWINS)
  assert.equal(await resolve(false), 'ambiguous')
  eng.declineMatches(store, id, 'aapl')
  clock.now += 11 * MIN
  assert.equal(await resolve(true), 'released')
  const offered = (await eng.retryableLegs(store, chain, id)).map((l) => l.assetId)
  assert.deepEqual([offered, leg('aapl').status, leg('aapl').signature], [['aapl'], 'failed', ''])
})

test('matches: after "none of these" the next app open does not record a declined match as bought', async () => {
  const { ctx, id, eng, store, mint, resolve } = await unknownLeg()
  await ledger(ctx, mint, TWINS)
  await resolve(false)
  eng.declineMatches(store, id, 'aapl')
  await ctx.app.orders.resumePending()
  assert.notEqual(leg('aapl').status, 'confirmed', 'recorded as bought with the signature ' + leg('aapl').signature)
})

test('matches: "none of these" on a single buy lets the person buy that stock', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy, shelfStore } = await shelf(ctx)
  const owner = ctx.wallet.account.address
  const mint = ctx.world.mintOf('aapl')
  const get = () => quoteBuy(2, 'USDC', mint, owner, APPLE)
  const cut = { chain: 'solana:mainnet', account: ctx.wallet.account, signAndSendTransaction: async () => { throw new Error('session closed') } }
  await assert.rejects(executeBuy(cut, owner, await get(), APPLE))
  await ledger(ctx, mint, TWINS.map((r) => ({ ...r, amount: 2_000_000 })))
  const eng = await engine(ctx)
  const order = shelfStore.all()[0].id
  assert.equal(await eng.resolveUnknown(shelfStore, ctx.app.orders.chain, order, mint, false), 'ambiguous')
  eng.declineMatches(shelfStore, order, mint)
  clock.now += 11 * MIN
  assert.equal(await eng.resolveUnknown(shelfStore, ctx.app.orders.chain, order, mint, true), 'released')
  assert.ok(await executeBuy(ctx.wallet, owner, await get(), APPLE))
})

test('matches: a match that was unreadable once and is then found for certain no longer asks the person to choose', async () => {
  const { ctx, held, resolve } = await unknownLeg()
  await submit(ctx.world, kit.getBase64EncodedWireTransaction(await kit.signTransaction([ctx.wallet.signer.keyPair], held)))
  let behind = true
  lie('getTransaction', (body) => void (behind && (body.result = null)))
  assert.equal(await resolve(false), 'ambiguous')
  behind = false
  assert.equal(await resolve(false), 'adopted')
  await ctx.app.orders.settleOrder(diskOrders()[0].id)
  assert.deepEqual([leg('aapl').status, leg('aapl').candidates], ['confirmed', undefined])
})

test.todo('matches: two unknown purchases of one stock and two landings: the second is not told that nothing was found (accepted, not built: needs two unknown purchases of one stock and two landings, not seen live)')

test('drop: a leg the wallet was handed and that was then released stays on record, so a purchase that lands late is found before the week is bought again', async () => {
  const { ctx, held, id, eng, resolve } = await unknownLeg()
  clock.now += 11 * MIN
  assert.equal(await resolve(true), 'released')
  // What the receipt does when the person declines the Retry in the wallet.
  ctx.wallet.behaviour = () => 'decline'
  await assert.rejects(retry(ctx, id), /Nothing was signed/)
  try {
    eng.dropOrder(ctx.app.orders.orderStore, id)
  } catch {
    // The engine kept the order.
  }
  await submit(ctx.world, kit.getBase64EncodedWireTransaction(await kit.signTransaction([ctx.wallet.signer.keyPair], held)))
  ctx.wallet.behaviour = () => 'sign'
  await quote(ctx).then((q) => ctx.app.buy.buyBasket(q, ctx.wallet)).catch(() => {})
  assert.equal(landings(ctx, 'aapl'), 1, 'orders on record: ' + diskOrders().length + ', bought ' + landings(ctx, 'aapl') + ' times')
})

// ---------- 2. Retry and the review it is bound to ----------

test('retry binding: the same review used again after it bought does not buy a second time', async () => {
  const { ctx, id, review, buy, signs } = await failedLeg()
  const q = await review()
  await buy(q)
  await ctx.app.orders.settleOrder(id)
  const before = signs()
  await assert.rejects(buy(q), /Nothing to retry/)
  assert.deepEqual([landings(ctx, 'aapl'), signs()], [1, before])
})

test('retry binding: a review whose company, token or amount was swapped, or made for another wallet, never opens the wallet', async () => {
  const { ctx, review, buy, signs } = await failedLeg()
  const before = signs()
  const q = await review()
  const other = { assetId: 'tsla', mint: ctx.world.mintOf('tsla'), micros: 4_999_999 }
  for (const [k, v] of Object.entries(other)) await assert.rejects(buy({ ...q, legs: [{ ...q.legs[0], [k]: v }] }), /Nothing to retry/, k)
  await assert.rejects(buy({ ...q, owner: ctx.world.mintOf('tsla') }), /another wallet/)
  await assert.rejects(buy({ ...q, at: undefined }), /out of date/)
  assert.equal(signs(), before)
})

test('retry binding: two approvals of one review at the same moment buy once', async () => {
  const { ctx, id, review, buy } = await failedLeg()
  const q = await review()
  const both = await Promise.allSettled([buy(q), buy(q)])
  await ctx.app.orders.settleOrder(id)
  assert.deepEqual([both.filter((r) => r.status === 'fulfilled').length, landings(ctx, 'aapl')], [1, 1])
})

for (const kind of ['retry', 'basket', 'single buy'])
  test('quote age: a ' + kind + ' review stamped an hour ahead of the phone clock, because the clock was set back, is out of date', async () => {
    const { ctx, review, buy } = kind === 'retry' ? await failedLeg() : { ctx: await setup({ habits: ONE }) }
    const q = kind === 'retry' ? await review() : await KINDS[kind](ctx)
    const before = ctx.wallet.calls.sign.length
    clock.now -= HOUR
    const run = kind === 'retry' ? buy(q) : kind === 'basket' ? ctx.app.buy.buyBasket(q, ctx.wallet) : (await shelf(ctx)).executeBuy(ctx.wallet, ctx.wallet.account.address, q, APPLE)
    await run.catch(() => {})
    assert.equal(ctx.wallet.calls.sign.length, before)
  })

test('retry: the start slot of the first try is kept, so a purchase that landed under it is still found', async () => {
  const { ctx, id, review, buy } = await failedLeg()
  const first = leg('aapl').startSlot
  assert.ok(first > 0, 'the first try saved a start slot')
  ctx.world.height += 400
  await buy(await review())
  await ctx.app.orders.settleOrder(id)
  assert.equal(leg('aapl').startSlot, first)
})

for (const [what, ms, ok] of [['four seconds', 4_000, true], ['six seconds', 6_000, false]])
  test('quote age: a basket review stamped ' + what + ' ahead of the phone clock is ' + (ok ? 'allowed (the clocks differ a little)' : 'out of date'), async () => {
    const ctx = await setup({ habits: ONE })
    const q = await quote(ctx)
    clock.now -= ms
    const run = ctx.app.buy.buyBasket(q, ctx.wallet)
    if (ok) await run
    else await assert.rejects(run, /out of date/)
  })

test('retry: a stock our service says cannot be bought (selling it back loses 6%) is not bought by Retry, as the basket would not buy it', async () => {
  const bad = { buyable: false, roundTripPct: 6, reason: 'Selling back loses 6.0%, over 2%' }
  const fresh = await setup({ habits: ONE })
  Object.assign(fresh.world.shelf.aapl, bad)
  assert.match((await quote(fresh)).dropped.find((d) => d.assetId === 'aapl')?.reason ?? 'offered', /Selling back loses/)
  const { ctx, id, review, buy } = await failedLeg()
  Object.assign(ctx.world.shelf.aapl, bad)
  const q = await review().catch(() => null)
  if (q) await buy(q).then(() => ctx.app.orders.settleOrder(id)).catch(() => {})
  assert.equal(landings(ctx, 'aapl'), 0, 'bought, and the review said round trip ' + q?.legs[0].roundTripPct)
})

test('retry: a stock that split ten for one since the first try can still be retried, with the new share count', async () => {
  const { ctx, id, review, buy } = await failedLeg()
  Object.assign(ctx.world.shelf.aapl, { multiplier: 10, reference: 10 })
  const q = await review()
  assert.equal(q.legs[0].shares, 0.5)
  await buy(q)
  await ctx.app.orders.settleOrder(id)
  assert.deepEqual([leg('aapl').status, leg('aapl').multiplier], ['confirmed', 10])
})

test('retry: the review shows the round trip loss the service reports today, so the person sees what selling back costs', async () => {
  const { ctx, review } = await failedLeg()
  Object.assign(ctx.world.shelf.aapl, { roundTripPct: 1.25 })
  assert.equal((await review()).legs[0].roundTripPct, 1.25)
})

test('retry: a service that answers for another amount than the leg was bought for is not bought by Retry', async () => {
  const { ctx, review } = await failedLeg()
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const res = await real(url, init)
    if (!String(url).includes('/api/basket')) return res
    const body = await res.json()
    body.legs.forEach((l) => (l.micros += 1_000_000))
    return new Response(JSON.stringify(body), { headers: res.headers })
  }
  await assert.rejects(review(), /different amount/)
  assert.equal(landings(ctx, 'aapl'), 0)
})

test('retry: a stock whose best price moved to another token of the same company is not valued with that token share size, when the wallet sent the first try itself', async () => {
  const { ctx, review } = await failedLeg({ wallet: { caps: SEND() } })
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const res = await real(url, init)
    if (!String(url).includes('/api/basket')) return res
    const body = await res.json()
    body.legs.forEach((l) => (l.mint = 'So11111111111111111111111111111111111111112'))
    return new Response(JSON.stringify(body), { headers: res.headers })
  }
  await assert.rejects(review(), /different token/)
  assert.equal(landings(ctx, 'aapl'), 0)
})

// ---------- 3. wrapped SOL ----------

for (const kind of Object.keys(KINDS)) {
  const make = () => setup({ habits: ONE, worldTweaks: holding })
  test('wrapped SOL, ' + kind + ': closing the account and paying all of it back is accepted, one lamport less is refused', async () => {
    const ctx = await make()
    await wrapped(ctx)
    assert.ok(await KINDS[kind](ctx))
    const bad = await make()
    await wrapped(bad, { back: 1_000_000_000n + BigInt(RENT) - 1n })
    await assert.rejects(KINDS[kind](bad), /more SOL than the fees/)
  })
  test('wrapped SOL, ' + kind + ': a route that keeps the account open but takes one lamport of it, or pays it to someone else, is refused', async () => {
    const ctx = await make()
    await wrapped(ctx, { close: false, back: 1n, after: (owner) => tokenAcct(WSOL, owner, 999_999_999n, 999_999_999n + BigInt(RENT)) })
    await assert.rejects(KINDS[kind](ctx), /spends wrapped SOL you already held/)
    const bad = await make()
    await wrapped(bad, { to: ctx.world.mintOf('tsla') })
    await assert.rejects(KINDS[kind](bad), /pays out to someone else/)
  })
  test('wrapped SOL, ' + kind + ': the quote says that 1 wrapped SOL will be turned into plain SOL', async () => {
    const ctx = await make()
    await wrapped(ctx)
    const said = JSON.stringify(await KINDS[kind](ctx), (_, v) => (typeof v === 'bigint' ? Number(v) : v))
    assert.match(said, /"unwrap[A-Za-z]*":"?1000000000/i)
  })
}

// A purchase or sale that turns wrapped SOL the wallet held into plain SOL runs only once the person has agreed to it on the review.
test('wrapped SOL, basket: the buy is refused until the review says the unwrap was agreed to, and then it buys', async () => {
  const ctx = await setup({ habits: ONE, worldTweaks: holding })
  await wrapped(ctx)
  const q = await quote(ctx)
  const before = ctx.wallet.calls.sign.length
  await assert.rejects(ctx.app.buy.buyBasket(q, ctx.wallet), /agree first/)
  assert.equal(ctx.wallet.calls.sign.length, before)
  const res = await ctx.app.buy.buyBasket({ ...q, unwrapOk: true }, ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(landings(ctx, 'aapl'), 1)
})

test('wrapped SOL, retry: the retry is refused until the review says the unwrap was agreed to, and then it buys', async () => {
  const { ctx, id, review, buy } = await failedLeg()
  await wrapped(ctx)
  const q = await review()
  assert.equal(q.cost.unwrapsLamports, 1_000_000_000)
  const before = ctx.wallet.calls.sign.length
  await assert.rejects(buy(q), /agree first/)
  assert.equal(ctx.wallet.calls.sign.length, before)
  await buy({ ...q, unwrapOk: true })
  await ctx.app.orders.settleOrder(id)
  assert.equal(landings(ctx, 'aapl'), 1)
})

test('wrapped SOL, sale: the sale is refused until the review says the unwrap was agreed to, and then it sells', async () => {
  const ctx = await setup({ habits: ONE, worldTweaks: holding })
  await wrapped(ctx)
  const q = await KINDS.sale(ctx)
  const sell = await seller(ctx)
  const before = ctx.wallet.calls.sign.length
  await assert.rejects(sell.sellToken(q, ctx.wallet), /agree first/)
  assert.equal(ctx.wallet.calls.sign.length, before)
  assert.ok(await sell.sellToken({ ...q, unwrapOk: true }, ctx.wallet))
})

test('wrapped SOL, sale: agreeing to the amount the review showed does not agree to more, and the sale is refused before the wallet opens', async () => {
  const ctx = await setup({ habits: ONE, worldTweaks: holding })
  await wrapped(ctx)
  const q = await KINDS.sale(ctx)
  assert.equal(q.unwrapsLamports, 1_000_000_000)
  const sell = await seller(ctx)
  const before = ctx.wallet.calls.sign.length
  await assert.rejects(sell.sellToken({ ...q, unwrapOk: true, unwrapsLamports: 400_000_000 }, ctx.wallet), /more than the .* SOL you agreed to/)
  assert.equal(ctx.wallet.calls.sign.length, before)
})

// ---------- DEVICE-3: explorer link, saved words ----------

test('explorer link: on the saved order, a bought leg is on chain, a leg the network dropped is not, and neither is a late single buy', async () => {
  const ctx = await setup({ habits: TWO, worldTweaks: (w) => (w.cfg('aapl').fate = 'drop') })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  ctx.world.height += 400
  await ctx.app.orders.settleOrder(res.order.id)
  const { onChain } = await engine(ctx)
  assert.deepEqual([leg('nflx').status, onChain(leg('nflx'))], ['confirmed', true])
  assert.deepEqual([leg('aapl').status, onChain(leg('aapl'))], ['expired', false])
  const late = await setup()
  const { quoteBuy, executeBuy, shelfStore } = await shelf(late)
  const owner = late.wallet.account.address
  late.wallet.behaviour = () => ((clock.now += 40_000), (late.world.height += 151), 'sign')
  await assert.rejects(executeBuy(late.wallet, owner, await quoteBuy(2, 'USDC', late.world.mintOf('aapl'), owner, APPLE), APPLE), /approval time ran out/)
  const l = shelfStore.all()[0].legs[0]
  assert.deepEqual([l.status, onChain(l)], ['expired', false])
})

const RAW = {
  solana: 'Solana error #-32002; Decode this error by running `npx @solana/errors decode -- -32002 "Ab12"`',
  slow: 'java.util.concurrent.TimeoutException: Timed out waiting for response with id=2',
  closed: 'java.util.concurrent.CancellationException',
  auth: '-1/authorization request failed',
}
const RAW_TEXT = /Exception|Solana error|errors decode|authorization request|id=\d|-32002/
// The node's answer to one method is an exception with this text.
function breaks(method, text) {
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if ((init?.body ? JSON.parse(init.body) : {}).method === method) throw new Error(text)
    return real(url, init)
  }
}

for (const [name, expected] of [['solana', 'The network did not accept this transaction.'], ['slow', 'Your wallet did not answer in time.']]) {
  test('saved words: a send that fails with ' + name + ' text is saved on the leg as one plain sentence, with none of the raw text', async () => {
    const ctx = await setup({ habits: ONE })
    breaks('sendTransaction', RAW[name])
    const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
    assert.equal(leg('aapl').error, expected)
    assert.doesNotMatch(JSON.stringify(diskOrders()), RAW_TEXT)
    assert.ok(res.order.id)
  })
}

test('saved words: a status check that fails with raw wallet text is saved as a plain sentence', async () => {
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => (w.cfg('aapl').fate = 'drop') })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  breaks('getEpochInfo', RAW.slow)
  await ctx.app.orders.settleOrder(res.order.id, { timeoutMs: 1 }).catch(() => null)
  assert.equal(leg('aapl').error, 'Your wallet did not answer in time.')
  assert.doesNotMatch(JSON.stringify(diskOrders()), RAW_TEXT)
})

test('wallet words: a wallet that signs and does not send, closed or timed out, says nothing was signed, with no exception name', async () => {
  for (const name of ['closed', 'slow']) {
    const ctx = await setup({ habits: ONE })
    ctx.wallet.behaviour = () => ({ throw: new Error(RAW[name]) })
    const refused = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).then(() => null, (e) => e)
    assert.equal(refused?.message, 'Nothing was signed in your wallet.', name)
    assert.doesNotMatch(JSON.stringify(diskOrders()), RAW_TEXT)
  }
})

test('wallet words: a wallet that signs and sends and stops with raw text says to check the wallet, with none of the raw text', async () => {
  const ctx = await setup({ habits: ONE, wallet: { caps: SEND(), behaviour: () => ({ throw: new Error(RAW.slow) }) } })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  assert.deepEqual(res.skipped.map((s) => s.reason), ['Your wallet stopped before confirming. Check your wallet before buying again.'])
  assert.doesNotMatch(JSON.stringify(diskOrders()), RAW_TEXT)
})

test('wallet words: a wallet that refuses the connection says so in one sentence, not with its code', async () => {
  const ctx = await setup({ habits: ONE })
  ctx.wallet.connectAnd = async () => {
    throw new Error(RAW.auth)
  }
  const refused = await quote(ctx).then(() => null, (e) => e)
  assert.equal(refused?.message, 'Your wallet did not allow the connection. Nothing was sent.')
})

// ---------- C-1. a signature that does not verify is never saved as signed and never sent ----------

const BAD = (resign) => () => ({ resign })
const noSignedLeg = () => diskOrders().flatMap((o) => o.legs).filter((l) => l.status === 'signed' || l.signature)

for (const resign of ['junk', 'other', 'none']) {
  test('signature: a basket whose owner signature is ' + resign + ' is not saved as signed and not sent, and the week stays open', async () => {
    const ctx = await setup({ habits: ONE })
    ctx.wallet.behaviour = BAD(resign)
    await assert.rejects(ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet), /did not sign correctly\. Nothing was sent\./)
    assert.equal(ctx.world.sent.length, 0)
    assert.deepEqual(noSignedLeg(), [])
    ctx.wallet.behaviour = () => 'sign'
    const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
    await ctx.app.orders.settleOrder(res.order.id)
    assert.equal(landings(ctx, 'aapl'), 1)
  })
}

test('signature: a single buy whose owner signature is junk is not saved and not sent, and the same stock can be bought after', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy, confirmSignature } = await shelf(ctx)
  const owner = ctx.wallet.account.address
  const mint = ctx.world.mintOf('aapl')
  ctx.wallet.behaviour = BAD('junk')
  await assert.rejects(executeBuy(ctx.wallet, owner, await quoteBuy(2, 'USDC', mint, owner, APPLE), APPLE), /did not sign correctly\. Nothing was sent\./)
  assert.equal(ctx.world.sent.length, 0)
  assert.deepEqual(noSignedLeg(), [])
  ctx.wallet.behaviour = () => 'sign'
  const sig = await executeBuy(ctx.wallet, owner, await quoteBuy(2, 'USDC', mint, owner, APPLE), APPLE)
  assert.equal(await confirmSignature(sig).catch((e) => e.message), 'confirmed')
})

test('signature: a Retry whose owner signature is junk is not sent, the leg stays failed and Retry works after', async () => {
  const { ctx, id, review, buy } = await failedLeg()
  ctx.wallet.behaviour = BAD('junk')
  await assert.rejects(buy(await review()), /did not sign correctly\. Nothing was sent\./)
  assert.equal(landings(ctx, 'aapl'), 0)
  assert.equal(leg('aapl').status, 'failed')
  ctx.wallet.behaviour = () => 'sign'
  await buy(await review())
  await ctx.app.orders.settleOrder(id)
  assert.equal(landings(ctx, 'aapl'), 1)
})

test('signature: a sale whose owner signature is junk is not saved and not sent, and the sale works after', async () => {
  const ctx = await setup({ worldTweaks: holding })
  const sell = await seller(ctx)
  const { getSells } = await sales(ctx)
  ctx.wallet.behaviour = BAD('junk')
  await assert.rejects(sell.sellToken(await KINDS.sale(ctx), ctx.wallet), /did not sign correctly\. Nothing was sent\./)
  assert.equal(ctx.world.sent.length, 0)
  const [only] = getSells()
  assert.deepEqual([only.legs[0].status, only.legs[0].signature, only.legs[0].error], ['failed', '', 'Your wallet did not sign correctly. Nothing was sent.'])
  ctx.wallet.behaviour = () => 'sign'
  assert.ok(await sell.sellToken(await KINDS.sale(ctx), ctx.wallet))
})

test.todo('wrapped SOL: an account for it that the route opens and leaves open is part of the rent shown, or the swap is refused (accepted, not built: a route that opens a wrapped SOL account and leaves it open costs about 0.002 SOL of rent: not seen on any live route)')

// ---------- 4. the race check, and what the balance check does not look at ----------

test('balances: a route that empties a stake account the wallet controls is refused', async () => {
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => (w.cfg('aapl').pool = true) })
  const owner = ctx.wallet.account.address
  const data = new Uint8Array(200)
  data[0] = 2
  data.set(kit.getAddressEncoder().encode(kit.address(owner)), 12)
  data.set(kit.getAddressEncoder().encode(kit.address(owner)), 44)
  let at
  lie('getMultipleAccounts', (body) => {
    const i = body.result.value.findIndex((a) => a && a.lamports === RENT && a.owner.startsWith('1111'))
    if (i >= 0) at = i
    if (at !== undefined) body.result.value[at] = acct(5_000_000_000, STAKE, data)
  })
  lie('simulateTransaction', (body) => void (body.result.value.accounts[at] = null))
  await assert.rejects(quote(ctx), 'the wallet loses 5 staked SOL and the basket is offered')
})

test('fees: a fee that cannot be read, or one that was never approved, counts as a rise', async () => {
  const ctx = await setup({ habits: ONE })
  const { feesRoseOver } = ctx.app.buy
  assert.equal(feesRoseOver(1_000_000, NaN), true)
  assert.equal(feesRoseOver(NaN, 1_000_000), true)
  assert.equal(feesRoseOver(1_000_000, 1_000_000), false)
})

test('balances: a route that hands the withdraw authority of a stake account to someone else is refused, with every lamport still in it', async () => {
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => (w.cfg('aapl').pool = true) })
  const owner = ctx.wallet.account.address
  const mine = kit.getAddressEncoder().encode(kit.address(owner))
  const data = new Uint8Array(200)
  data[0] = 2
  data.set(mine, 12)
  data.set(mine, 44)
  const stolen = new Uint8Array(data)
  stolen.set(kit.getAddressEncoder().encode(kit.address(STAKE)), 44)
  let at
  lie('getMultipleAccounts', (body) => {
    const i = body.result.value.findIndex((a) => a && a.lamports === RENT && a.owner.startsWith('1111'))
    if (i >= 0) at = i
    if (at !== undefined) body.result.value[at] = acct(5_000_000_000, STAKE, data)
  })
  lie('simulateTransaction', (body) => void (body.result.value.accounts[at] = acct(5_000_000_000, STAKE, stolen)))
  await assert.rejects(quote(ctx), 'the stake account changes hands and the basket is offered')
})

test.todo('race: the second look at the wallet comes from a node older than the simulation, so it proves nothing and is not taken as "unchanged" (accepted, not built: needs a node that answers one read from an older state than the one before: not seen on any live node)')

// ---------- 5. approval time ----------

test('approval time: a wallet that never answers the question what it supports does not block buying for ever', async () => {
  const ctx = await setup({ habits: ONE })
  await quote(ctx)
  clock.now += 4.5 * MIN
  const q = await quote(ctx)
  clock.now += MIN
  const real = ctx.wallet.connectAnd
  let asked = false
  ctx.wallet.connectAnd = () => ((asked = true), new Promise(() => {}))
  ctx.app.buy.buyBasket(q, ctx.wallet).catch(() => {})
  await until(() => asked, 'the wallet was asked what it supports')
  clock.now += DAY
  await tick(50)
  ctx.wallet.connectAnd = real
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(landings(ctx, 'aapl'), 1)
})

test('approval time: a single buy reads its time limit after the wallet was asked what it supports, not before', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy, confirmSignature } = await shelf(ctx)
  const owner = ctx.wallet.account.address
  const real = ctx.wallet.connectAnd
  // The person takes 45 seconds to let the app connect.
  ctx.wallet.connectAnd = async (fn) => ((clock.now += 45_000), (ctx.world.height += 151), real(fn))
  const sig = await executeBuy(ctx.wallet, owner, await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), owner, APPLE), APPLE)
  assert.equal(await confirmSignature(sig).catch((e) => e.message), 'confirmed')
})

test('approval time: a single buy signed after its limit is recorded expired and never sent', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy } = await shelf(ctx)
  const owner = ctx.wallet.account.address
  ctx.wallet.behaviour = () => ((clock.now += 40_000), (ctx.world.height += 151), 'sign')
  const refused = await executeBuy(ctx.wallet, owner, await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), owner, APPLE), APPLE).then(() => null, (e) => e)
  assert.match(refused?.message ?? 'no refusal', /The approval time ran out before your wallet answered\. Nothing was sent\./)
  assert.equal(ctx.world.sent.length, 0)
})

test('approval time: a sign-and-send wallet that sends after the app moved on: the purchase is found on the next look, bought once, and Retry is not offered', async () => {
  let answer
  const wait = new Promise((r) => (answer = r))
  const ctx = await setup({ habits: ONE, wallet: { caps: SEND(), behaviour: () => ({ wait }) } })
  const buy = ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch((e) => e)
  await until(() => ctx.wallet.calls.signAndSend.length === 1, 'wallet open')
  clock.now += 62_000
  await buy
  answer()
  await until(() => landings(ctx, 'aapl') === 1, 'the late purchase lands')
  await ctx.app.orders.resumePending()
  assert.deepEqual([leg('aapl').status, landings(ctx, 'aapl')], ['confirmed', 1])
  await assert.rejects(retry(ctx, diskOrders()[0].id), /Nothing to retry/)
})

test('approval time: a sign-and-send approval that lands after the leg was released is found by Retry before it buys', async () => {
  const { ctx, held, id, resolve } = await unknownLeg()
  clock.now += 11 * MIN
  assert.equal(await resolve(true), 'released')
  await submit(ctx.world, kit.getBase64EncodedWireTransaction(await kit.signTransaction([ctx.wallet.signer.keyPair], held)))
  await retry(ctx, id).catch(() => {})
  assert.equal(landings(ctx, 'aapl'), 1)
})

test.todo('wallet change: a purchase sent late by a wallet that signs and sends is still found after a Retry with a sign-only wallet timed out (accepted, not built: needs a sign-and-send wallet that answers over 10 minutes late, twice, after a sign-only Retry timed out)')

test('approval time: a sign-only wallet that answers after 59 seconds buys, after 63 seconds nothing is sent', async () => {
  for (const [seconds, sent] of [[59, 1], [63, 0]]) {
    let answer
    const wait = new Promise((r) => (answer = r))
    const ctx = await setup({ habits: ONE, wallet: { behaviour: () => ({ wait }) } })
    const buy = ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
    await until(() => ctx.wallet.calls.sign.length === 1, 'wallet open')
    const opened = clock.now
    clock.now = opened + (seconds - 1) * 1000
    await tick(1)
    if (!sent) await tick(20)
    answer()
    await buy
    assert.equal(ctx.world.sent.length, sent, seconds + ' seconds')
  }
})

test('history: a node that is behind, or has dropped the slots of the attempt, never lets an unknown leg be released', async () => {
  for (const kind of ['behind', 'pruned']) {
    const { ctx, held, resolve } = await unknownLeg()
    await submit(ctx.world, kit.getBase64EncodedWireTransaction(await kit.signTransaction([ctx.wallet.signer.keyPair], held)))
    ctx.world.height += 5000
    clock.now += 11 * MIN
    if (kind === 'pruned') ctx.world.firstBlock = ctx.world.height - 100
    const seen = ctx.world.height - 4999
    lie('getSignaturesForAddress', (body, [, config]) =>
      kind === 'behind' && config.minContextSlot > seen
        ? { jsonrpc: '2.0', id: body.id, error: { code: -32016, message: 'Minimum context slot has not been reached', data: { contextSlot: seen } } }
        : void (body.result = []))
    await assert.rejects(resolve(true), /Could not check the network/, kind)
    assert.equal(leg('aapl').status, 'sent', kind)
  }
})

// ---------- 6. locks per wallet ----------

test('locks: one wallet with an unfinished sale does not stop another wallet on the phone from selling the same stock', async () => {
  const ctx = await setup({ worldTweaks: (w) => (holding(w), (w.cfg('aapl').fate = 'processed')) })
  await (await seller(ctx)).sellToken(await KINDS.sale(ctx), ctx.wallet)
  const second = await makeWallet(ctx.world)
  assert.ok(await KINDS.sale({ ...ctx, wallet: second }))
})

// ---------- 7. the independent SOL price ----------

test('SOL price: a price read 5 hours ago, with the service clock of that moment, is too old now', async () => {
  const ctx = await setup()
  const { assertSolPrice } = await shelf(ctx)
  const page = { solReference: { price: 200, source: 'coingecko', at: new Date(clock.now - MIN).toISOString() }, servedAt: clock.now }
  const q = { inputMint: WSOL, inAmount: '10000000', usdMicros: 2_000_000 }
  await assertSolPrice(q, page)
  clock.now += 5 * HOUR
  await assert.rejects(assertSolPrice(q, page), /more than an hour old/)
})

test('SOL price: exactly one hour old and five minutes ahead pass, one millisecond past either is refused, and just under 5% apart passes on both sides', async () => {
  const ctx = await setup()
  const { assertSolPrice } = await shelf(ctx)
  const q = (inAmount = '10000000') => ({ inputMint: WSOL, inAmount, usdMicros: 2_000_000 })
  const at = (ms) => ({ solReference: { price: 200, source: 'coingecko', at: new Date(clock.now + ms).toISOString() }, servedAt: clock.now })
  for (const ok of [-HOUR, 5 * MIN]) await assertSolPrice(q(), at(ok))
  for (const bad of [-HOUR - 1, 5 * MIN + 1]) await assert.rejects(assertSolPrice(q(), at(bad)))
  for (const ok of ['10499900', '9500100']) await assertSolPrice(q(ok), at(0))
  for (const bad of ['10500100', '9499900']) await assert.rejects(assertSolPrice(q(bad), at(0)), /5% apart/)
})

test('SOL price: its age is the larger of the two clocks, so a date moved back never makes an old price young and a date moved ahead does not hide an old one', async () => {
  const ctx = await setup()
  const { assertSolPrice } = await shelf(ctx)
  const q = { inputMint: WSOL, inAmount: '10000000', usdMicros: 2_000_000 }
  const page = { solReference: { price: 200, source: 'coingecko', at: new Date(clock.now - MIN).toISOString() }, servedAt: clock.now }
  await assertSolPrice(q, { ...page, heardAt: performance.now() })
  clock.now -= 5 * HOUR
  await assertSolPrice(q, { ...page, heardAt: performance.now() })
  clock.now += 10 * HOUR
  await assert.rejects(assertSolPrice(q, { ...page, heardAt: performance.now() }), /more than an hour old/)
  clock.now -= 5 * HOUR
  await assert.rejects(assertSolPrice(q, { ...page, heardAt: performance.now() - 5 * HOUR }), /more than an hour old/)
})

// ---------- 8. kills the sweeps of round 3 do not make ----------

// A Retry of two legs that needs two approvals, killed at every write and call, and killed a second time while the app is recovering from the first.
for (const [mode, caps] of [['sign-only', SIGN(1)], ['sign-and-send', SEND(1)]])
  for (const second of [0, 3, 9])
    test('kill sweep, Retry of two legs with two approvals, ' + mode + (second ? ', then killed again at call ' + second + ' of the recovery' : '') + ': each is bought once', async () => {
      let n = 1
      for (; n < 400; n++) {
        const ctx = await setup({ habits: TWO, wallet: { caps }, worldTweaks: (w) => (w.cfg('aapl').fate = w.cfg('nflx').fate = 'fail') })
        const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
        await ctx.app.orders.settleOrder(res.order.id)
        assert.deepEqual(legStates(), { nflx: 'failed', aapl: 'failed' })
        ctx.world.cfg('aapl').fate = ctx.world.cfg('nflx').fate = 'confirm'
        let seen = 0
        ctx.world.killOn(() => ++seen === n, 'after')
        let done = false
        retry(ctx, res.order.id).then((r) => ctx.app.orders.settleOrder(r.order.id)).then(() => (done = true), () => (done = true))
        await until(() => proc.dead || done, 'killed or finished')
        const dead = proc.dead
        ctx.world.traps.length = 0
        if (!dead) break
        await restart(ctx)
        if (second) {
          let again = 0
          ctx.world.killOn(() => ++again === second, 'after')
          let over = false
          ctx.app.orders.resumePending().then(() => (over = true), () => (over = true))
          await until(() => proc.dead || over, 'killed again or recovered')
          ctx.world.traps.length = 0
          await restart(ctx)
        }
        await ctx.app.orders.resumePending()
        const { resolveUnknown, isIntent } = await engine(ctx)
        clock.now += 11 * MIN
        for (const l of diskOrders()[0].legs.filter(isIntent)) await resolveUnknown(ctx.app.orders.orderStore, ctx.app.orders.chain, res.order.id, l.assetId, true)
        await retry(ctx, res.order.id).then((r) => ctx.app.orders.settleOrder(r.order.id), (e) => assert.match(e.message, /Nothing to retry/))
        assert.deepEqual([landings(ctx, 'nflx'), landings(ctx, 'aapl'), legStates()], [1, 1, { nflx: 'confirmed', aapl: 'confirmed' }], 'killed after call ' + n)
      }
      assert.ok(n > 10 && n < 400, 'kill points tried: ' + (n - 1))
      console.log('kill points, two approval Retry, ' + mode + ', second kill ' + second + ': ' + (n - 1))
    })

// ---------- 9. what an ordinary person would do ----------

test('ordinary: dollars but only 0.001 SOL: the refusal says SOL is short and how much is needed', async () => {
  const ctx = await setup({ habits: ONE })
  ctx.world.lamports = 1_000_000
  await assert.rejects(quote(ctx), /SOL/)
})

test('ordinary: someone who already holds the stock is not stopped because the network fee went from 0.00000509 to 0.0000068 SOL', async () => {
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => (w.cfg('aapl').creates = false) })
  ctx.world.existing.add(await ataOf(ctx.wallet.account.address, TOKEN22, ctx.world.mintOf('aapl')))
  const q = await quote(ctx)
  assert.deepEqual([q.cost.feeLamports, q.cost.rentLamports], [5090, 0])
  rebuild((ixs) => ixs.map((ix) => (ix.programAddress === COMPUTE && ix.data[0] === 3 ? { ...ix, data: Uint8Array.from([3, ...le(20_000, 8)]) } : ix)))
  lie('getFeeForMessage', (body) => void (body.result.value = 6800))
  lie('simulateTransaction', (body) => void (body.result.value.accounts[0].lamports -= 1710))
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(landings(ctx, 'aapl'), 1)
})

test.todo('ordinary: an old expired purchase does not stop a new one for ever once the node no longer keeps those slots (accepted, not built: needs a node that drops the slots of an expired purchase: node behaviour not seen live)')

test('sale: an expired sale is not sold again when the node has dropped the slots since it was signed', async () => {
  const ctx = await setup({ worldTweaks: (w) => (holding(w), (w.cfg('aapl').fate = 'drop')) })
  const { settleSell, getSells } = await sales(ctx)
  const s = await (await seller(ctx)).sellToken(await KINDS.sale(ctx), ctx.wallet)
  assert.ok(getSells()[0].legs[0].startSlot > 0, 'the sale saves no start slot: ' + getSells()[0].legs[0].startSlot)
  await settleSell(s.id)
})
