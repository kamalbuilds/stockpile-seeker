// Fifth attack on the money path: only what changed between 7a22125 and c6dd873. Each test states what SHOULD happen, so a red test is a hole that still works.
// The report is .progress/ATTACK-ROUND-5.md. Run: node --test src/features/basket/test/attack-round5.test.mjs
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import * as kit from '@solana/kit'

import { ataOf, clock, diskOrders, MINT, makeWallet, quote, RENT, retry, setup, SRC, until } from './harness.mjs'

const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const WSOL = 'So11111111111111111111111111111111111111112'
const SOL = 1_000_000_000n
const HOUR = 3_600_000
const ONE = [['aapl', 100]]
const APPLE = { mint: MINT('aapl'), issuer: 'xStocks', name: 'Apple', symbol: 'AAPLx', decimals: 8, multiplier: 1, reference: 100 }
const { WRITABLE: W, WRITABLE_SIGNER: WS } = kit.AccountRole
const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const shelf = (ctx) => load(ctx, 'features/shelf/util/buy.ts')
const leg = (id) => diskOrders().flatMap((o) => o.legs).find((l) => l.assetId === id)
const landings = (ctx, id) => [...ctx.world.landed.values()].filter((l) => l.id === id && !l.err).length
const reply = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })

// Changes the node's answer to one method, after the harness has made it. setup() installs a clean network again.
function lie(method, change) {
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const req = init?.body ? JSON.parse(init.body) : {}
    const res = await real(url, init)
    if (req.method !== method) return res
    const body = await res.json()
    change(body, req.params)
    return reply(body)
  }
}
const acct = (lamports, owner, data) => ({ data: [Buffer.from(data).toString('base64'), 'base64'], executable: false, lamports: Number(lamports), owner, rentEpoch: 0, space: data.length })
// The wallet holds wrapped SOL (held.amount, which a test may change) and the route closes that account and pays all of it back, as Jupiter does live.
async function holdsWrapped(ctx, held) {
  const owner = ctx.wallet.account.address
  const ata = await ataOf(owner, TOKEN, WSOL)
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const res = await real(url, init)
    if (!String(url).endsWith('/swap')) return res
    const body = await res.json()
    const message = kit.decompileTransactionMessage(kit.getCompiledTransactionMessageDecoder().decode(kit.getTransactionDecoder().decode(kit.getBase64Encoder().encode(body.swapTransaction)).messageBytes))
    const close = { programAddress: TOKEN, data: Uint8Array.from([9]), accounts: [{ address: ata, role: W }, { address: owner, role: W }, { address: owner, role: WS }] }
    return reply({ ...body, swapTransaction: kit.getBase64EncodedWireTransaction(kit.compileTransaction({ ...message, instructions: [...message.instructions, close] })) })
  }
  const account = () => {
    const d = new Uint8Array(165)
    d.set(kit.getAddressEncoder().encode(kit.address(WSOL)), 0)
    d.set(kit.getAddressEncoder().encode(kit.address(owner)), 32)
    new DataView(d.buffer).setBigUint64(64, held.amount, true)
    d[108] = 1
    return acct(held.amount + BigInt(RENT), TOKEN, d)
  }
  lie('getMultipleAccounts', (body, [keys]) => void (keys.includes(ata) && (body.result.value[keys.indexOf(ata)] = account())))
  lie('simulateTransaction', (body, [, { accounts }]) => {
    const { value } = body.result
    value.accounts[accounts.addresses.indexOf(ata)] = null
    value.accounts[accounts.addresses.indexOf(owner)].lamports += Number(held.amount) + RENT
  })
}
// A one-company basket whose first try was refused on chain.
async function failedLeg() {
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => (w.cfg('aapl').fate = 'fail') })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(leg('aapl').status, 'failed')
  ctx.world.cfg('aapl').fate = 'confirm'
  return { ctx, id: res.order.id }
}

// ---------- 1. the owner's signature ----------

test('signature: a valid answer passes when its bytes come as another byte type, or is decoded again from the wire', async () => {
  for (const change of [
    (s) => ({ ...s, messageBytes: Buffer.from(s.messageBytes), signatures: Object.fromEntries(Object.entries(s.signatures).map(([k, v]) => [k, Buffer.from(v)])) }),
    (s) => kit.getTransactionDecoder().decode(kit.getTransactionEncoder().encode(s)),
  ]) {
    const ctx = await setup({ habits: ONE })
    const sign = ctx.wallet.signTransactions
    ctx.wallet.signTransactions = async (txs) => (await sign(txs)).map(change)
    const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
    await ctx.app.orders.settleOrder(res.order.id)
    assert.equal(landings(ctx, 'aapl'), 1)
  }
})

test('signature: a wallet that signs with another of its accounts is refused, nothing is sent and the week stays open', async () => {
  const ctx = await setup({ habits: ONE })
  const other = await kit.generateKeyPairSigner()
  const sign = ctx.wallet.signTransactions
  const q = await quote(ctx)
  ctx.wallet.signTransactions = async (txs) => txs.map((t) => ({ ...t, signatures: { [other.address]: new Uint8Array(64).fill(1) } }))
  await assert.rejects(ctx.app.buy.buyBasket(q, ctx.wallet), /did not sign correctly\. Nothing was sent/)
  assert.deepEqual([ctx.world.sent.length, diskOrders().length], [0, 0])
  ctx.wallet.signTransactions = sign
  await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
})

// ---------- 2. what a review is bound to ----------

test('consent: agreeing to unwrap 1 SOL does not agree to unwrap 5 SOL that arrived since, single buy', async () => {
  const ctx = await setup()
  const held = { amount: SOL }
  await holdsWrapped(ctx, held)
  const { quoteBuy, executeBuy } = await shelf(ctx)
  const owner = ctx.wallet.account.address
  const q = await quoteBuy(2, 'USDC', APPLE.mint, owner, APPLE)
  assert.equal(q.cost.unwrapsLamports, Number(SOL))
  held.amount = 5n * SOL
  await assert.rejects(executeBuy(ctx.wallet, owner, { ...q, unwrapOk: true }, APPLE), /wrapped SOL/)
})

test('consent: agreeing to unwrap 1 SOL does not agree to unwrap 5 SOL that arrived since, basket', async () => {
  const ctx = await setup({ habits: ONE })
  const held = { amount: SOL }
  await holdsWrapped(ctx, held)
  const q = await quote(ctx)
  assert.equal(q.cost.unwrapsLamports, Number(SOL))
  held.amount = 5n * SOL
  await assert.rejects(ctx.app.buy.buyBasket({ ...q, unwrapOk: true }, ctx.wallet), /wrapped SOL/)
})

test('consent: the same amount that was agreed to goes through, and without consent it does not', async () => {
  const ctx = await setup({ habits: ONE })
  await holdsWrapped(ctx, { amount: SOL })
  const q = await quote(ctx)
  await assert.rejects(ctx.app.buy.buyBasket(q, ctx.wallet), /Review it and agree first/)
  await ctx.app.buy.buyBasket({ ...q, unwrapOk: true }, ctx.wallet)
  assert.equal(ctx.wallet.calls.sign.length, 1)
})

test('wallet switch: a single buy reviewed for one wallet is not bought by another one connected since', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy } = await shelf(ctx)
  const q = await quoteBuy(2, 'USDC', APPLE.mint, ctx.wallet.account.address, APPLE)
  const second = await makeWallet(ctx.world)
  await executeBuy(second, second.account.address, q, APPLE).catch(() => {})
  assert.equal(second.calls.sign.length, 0, 'the second wallet was asked to sign the review of the first')
})

// ---------- 3. approval signed too late ----------

test('late: a single buy recorded expired is never sent afterwards, and buying again buys once', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy, resumeShelfBuys, confirmSignature } = await shelf(ctx)
  const owner = ctx.wallet.account.address
  const get = () => quoteBuy(2, 'USDC', APPLE.mint, owner, APPLE)
  ctx.wallet.behaviour = () => ((clock.now += 40_000), (ctx.world.height += 151), 'sign')
  await assert.rejects(executeBuy(ctx.wallet, owner, await get(), APPLE), /Nothing was sent/)
  await resumeShelfBuys()
  assert.equal(ctx.world.sent.length, 0)
  ctx.wallet.behaviour = () => 'sign'
  assert.equal(await confirmSignature(await executeBuy(ctx.wallet, owner, await get(), APPLE)), 'confirmed')
  assert.equal(landings(ctx, 'aapl'), 1)
})

test('late: one node that answers a height far too high stops the purchase, and it is not sent later', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy, resumeShelfBuys } = await shelf(ctx)
  const owner = ctx.wallet.account.address
  const q = await quoteBuy(2, 'USDC', APPLE.mint, owner, APPLE)
  lie('getBlockHeight', (body) => void (body.result = 999_999_999))
  await assert.rejects(executeBuy(ctx.wallet, owner, q, APPLE), /Nothing was sent/)
  await resumeShelfBuys()
  assert.equal(ctx.world.sent.length, 0)
})

// ---------- 4. the question what the wallet supports ----------

test('support: a person who needs 20 seconds to unlock the wallet can still buy', async () => {
  const ctx = await setup({ habits: ONE })
  const real = ctx.wallet.connectAnd
  ctx.wallet.connectAnd = async (fn) => {
    const from = clock.now
    await until(() => clock.now >= from + 20_000, '20 seconds')
    return real(fn)
  }
  assert.equal(await quote(ctx).then(() => 'quoted', (e) => e.message), 'quoted')
})

test('support: an answer that comes after the minute is kept, so the next try does not open the wallet again', async () => {
  const ctx = await setup({ habits: ONE })
  const real = ctx.wallet.connectAnd
  ctx.wallet.connectAnd = async (fn) => {
    const from = clock.now
    await until(() => clock.now >= from + 70_000, '70 seconds')
    return real(fn)
  }
  await assert.rejects(quote(ctx), /did not answer/)
  clock.now += 15_000
  await until(() => ctx.wallet.calls.caps === 1, 'the late answer')
  ctx.wallet.connectAnd = async () => assert.fail('the wallet was asked again')
  assert.equal(await quote(ctx).then(() => 'quoted', (e) => e.message), 'quoted')
})

// ---------- 5. Retry when another issuer is now cheaper ----------

test('retry: a leg whose company is now cheapest on another issuer token can still be bought this week', async () => {
  const { ctx, id } = await failedLeg()
  // The service picks one of up to three issuers by price on every call. Here another one wins for the rest of the week.
  const flipped = MINT('tsla')
  ctx.world.shelf.aapl = { ...ctx.world.shelf.aapl, mint: flipped }
  const said = await retry(ctx, id).then(() => null, (e) => e.message)
  const again = await quote(ctx).then((q) => ctx.app.buy.buyBasket(q, ctx.wallet)).then(() => null, (e) => e.message)
  assert.ok(said === null || again === null, 'Retry: ' + said + ' | New basket: ' + again)
})

test('retry: a sign-only leg that failed on chain takes the new token, the review says so, the record keeps the old token and signature, and a second retry buys nothing', async () => {
  const { ctx, id } = await failedLeg()
  const old = leg('aapl')
  ctx.world.shelf.aapl = { ...ctx.world.shelf.aapl, mint: MINT('tsla'), issuer: 'Ondo Finance' }
  const order = () => ctx.app.orders.getOrders()[0]
  const review = await ctx.app.buy.quoteRetry(order(), ['aapl'], ctx.wallet)
  const [shown] = review.legs
  assert.deepEqual([shown.mintChanged, shown.previousMint, shown.mint, shown.issuer], [true, old.mint, MINT('tsla'), 'Ondo Finance'])
  await ctx.app.buy.retryLegs(id, ctx.wallet, review)
  await ctx.app.orders.settleOrder(id)
  const now = leg('aapl')
  assert.deepEqual([now.status, now.mint, now.prevMints, now.prevSignatures], ['confirmed', MINT('tsla'), [old.mint], [old.signature]])
  assert.equal([...ctx.world.landed.values()].filter((l) => !l.err).length, 1)
  assert.deepEqual(await retry(ctx, id).then(() => 'bought again', (e) => e.message.slice(0, 16)), 'Nothing to retry')
})

test('retry: a leg the wallet sent itself cannot be pushed onto another token by a review that says the token changed', async () => {
  const ctx = await setup({ habits: ONE, wallet: { caps: { max_transactions_per_request: 10, features: ['solana:signAndSendTransaction'] } }, worldTweaks: (w) => (w.cfg('aapl').fate = 'fail') })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(leg('aapl').status, 'failed')
  ctx.world.cfg('aapl').fate = 'confirm'
  const order = () => ctx.app.orders.getOrders()[0]
  const review = await ctx.app.buy.quoteRetry(order(), ['aapl'], ctx.wallet)
  const sent = ctx.world.sent.length
  const forged = { ...review, legs: review.legs.map((l) => ({ ...l, mint: MINT('tsla'), mintChanged: true, previousMint: l.mint })) }
  await assert.rejects(ctx.app.buy.retryLegs(res.order.id, ctx.wallet, forged))
  assert.deepEqual([ctx.world.sent.length, leg('aapl').mint], [sent, MINT('aapl')])
})

// ---------- 3b. the real end of the approval ----------

test('approval: both buys and the basket say when the answer is still taken, a grace after the time limit the wallet was given', async () => {
  const ctx = await setup({ habits: ONE })
  const { quoteBuy, executeBuy } = await shelf(ctx)
  const owner = ctx.wallet.account.address
  const seen = []
  await executeBuy(ctx.wallet, owner, await quoteBuy(2, 'USDC', APPLE.mint, owner, APPLE), APPLE, (untilMs, answerBy) => seen.push({ untilMs, answerBy }))
  assert.equal(seen.length, 1)
  assert.equal(seen[0].answerBy - seen[0].untilMs, 30_000, 'answerBy is the limit plus the grace')
  const windows = []
  const other = await setup({ habits: ONE })
  await other.app.buy.buyBasket(await quote(other), other.wallet, { onWindow: (w) => windows.push(w) })
  assert.equal(windows.length, 1)
  assert.equal(windows[0].answerBy - windows[0].expiresAt, 30_000)
})

// ---------- 6. plain words ----------

const BUSY = 'Solana error #8100002; Decode this error by running ' + String.fromCharCode(96) + 'npx @solana/errors decode -- 8100002 "c3RhdHVzQ29kZT00Mjk="' + String.fromCharCode(96)

test('words: a purchase on its way whose status read was refused by a busy node (429) is not said to be refused by the network', async () => {
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => (w.cfg('aapl').fate = 'drop') })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  assert.equal(leg('aapl').status, 'sent')
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (String(init?.body).includes('getSignatureStatuses')) throw new Error(BUSY)
    return real(url, init)
  }
  await ctx.app.orders.settleOrder(res.order.id, { timeoutMs: 1 })
  assert.doesNotMatch(leg('aapl').error ?? '', /did not accept/, 'status ' + leg('aapl').status + ', error: ' + leg('aapl').error)
})

test('words: a purchase the chain rejected says so on the receipt', async () => {
  const { ctx } = await failedLeg()
  const { legWords } = await load(ctx, 'features/basket/ui/problems.ts')
  assert.match(legWords(leg('aapl').error), /No stock was bought, only the network fee was paid/, 'saved: ' + leg('aapl').error + ' | shown: ' + legWords(leg('aapl').error))
})

// ---------- 7. age of the SOL price ----------

// Android's performance.now() runs on the monotonic clock, which stands still while the phone sleeps.
async function solPriceAfter({ wall, steady }) {
  const ctx = await setup()
  const { assertSolPrice, SOL_MINT } = await shelf(ctx)
  const real = performance.now
  const t0 = real.call(performance)
  try {
    performance.now = () => t0
    const asset = { servedAt: clock.now, heardAt: performance.now(), solReference: { price: 100, source: 'coingecko', at: new Date(clock.now).toISOString() } }
    clock.now += wall
    performance.now = () => t0 + steady
    return await assertSolPrice({ inputMint: SOL_MINT, inAmount: '20000000', usdMicros: 2_000_000 }, asset).then(() => 'accepted', (e) => e.message)
  } finally {
    performance.now = real
  }
}
test('SOL price: heard five hours ago is refused, by either clock', async () => {
  assert.match(await solPriceAfter({ wall: 0, steady: 5 * HOUR }), /more than an hour old/, 'phone date set back')
  assert.match(await solPriceAfter({ wall: 5 * HOUR, steady: 1000 }), /more than an hour old/, 'phone slept')
})
