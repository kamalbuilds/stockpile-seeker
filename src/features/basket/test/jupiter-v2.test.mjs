// Jupiter Swap API V2. Jupiter hands out instructions and the app puts the transaction together, so a hostile answer, a hostile service
// and Jupiter's own request limit are all new ways in. Every flow test needs the wallet never to be asked for what was refused.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import * as kit from '@solana/kit'

import { FIRST_V2_APP, JUPITER_HOSTS as SERVER_HOSTS, olderThan as serverOlder, UPDATE } from '../../../../server/lib/app.js'
import { ataOf, builtSwap, clock, diskOrders, isBuild, legStates, makeWallet, MINT, onBuild, planOf, quote, restart, retry, routeData, setup, SRC, toWire, USDC } from './harness.mjs'
import { disk } from './mmkv-double.mjs'

const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const SYSTEM = '11111111111111111111111111111111'
const COMPUTE = 'ComputeBudget111111111111111111111111111111'
const STRANGER = kit.getBase58Decoder().decode(new Uint8Array(32).fill(66))
const TABLE = kit.getBase58Decoder().decode(new Uint8Array(32).fill(77))
const { WRITABLE: W, WRITABLE_SIGNER: WS } = kit.AccountRole
const le = (n, len) => Array.from({ length: len }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 255n))
const b64 = (bytes) => Buffer.from(bytes).toString('base64')
const ONE = [['aapl', 100]]
const builds = (ctx) => ctx.world.calls.filter((c) => c.name === 'build')
const opened = (ctx) => ctx.wallet.calls.sign.length + ctx.wallet.calls.signAndSend.length

// ---------- where the app sends its questions ----------

test('host: the service may only pick a listed host and a whole version, anything else is the built-in address', async () => {
  const ctx = await setup()
  const { readConfig, BUILT_IN, JUPITER_HOSTS } = await load(ctx, 'features/shelf/data-access/app-config.ts')
  const to = (host, version) => readConfig({ jupiter: { host, version } }).jupiter
  assert.equal(BUILT_IN.jupiter, 'https://api.jup.ag/swap/v2')
  assert.equal(to('api.jup.ag', 3), 'https://api.jup.ag/swap/v3')
  for (const host of ['lite-api.jup.ag', 'evil.example', 'api.jup.ag.evil.example', 'evil.example/api.jup.ag', 'api.jup.ag@evil.example', 'https://api.jup.ag', 'API.JUP.AG', ' api.jup.ag', 'xapi.jup.ag', ['api.jup.ag'], null, 7])
    assert.equal(to(host, 2), BUILT_IN.jupiter, String(host))
  for (const version of [1, 0, 10, 2.5, '2', '2/../../evil', NaN, null, [2]]) assert.equal(to('api.jup.ag', version), BUILT_IN.jupiter, String(version))
  for (const junk of [null, undefined, 'x', 7, [], {}, { jupiter: 'https://evil.example' }]) assert.deepEqual(readConfig(junk), BUILT_IN)
  assert.deepEqual(JUPITER_HOSTS, SERVER_HOSTS, 'the service can only offer what the app accepts')
})

test('host: a service that was taken over cannot move a basket, a single buy or the saved answer off Jupiter', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.appConfig = { jupiter: { host: 'evil.example', version: 2 }, minVersion: '0.0.0' }) })
  const { quoteBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  assert.equal((await quote(ctx)).legs.length, 3)
  assert.ok(await quoteBuy(2, 'USDC', MINT('aapl'), ctx.wallet.account.address))
  assert.ok(builds(ctx).length > 0)
  assert.ok(builds(ctx).every((c) => c.url.startsWith('https://api.jup.ag/swap/v2/build?')))
  ctx.world.appConfig = undefined
  for (const bad of ['{"host":"evil.example","version":2}', '{"host":"api.jup.ag","version":1}', '{', 'null', '[]', '"x"']) {
    disk.set('app-config:answer', bad)
    await restart(ctx)
    assert.equal((await load(ctx, 'features/shelf/data-access/app-config.ts')).$config.get().jupiter, 'https://api.jup.ag/swap/v2', bad)
  }
})

// Jupiter at /swap/v3 answers like v2 does, unless a test bends it.
function v3(answer) {
  const real = globalThis.fetch
  const seen = []
  const state = { down: false, seen }
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url))
    if (u.pathname === '/api/app' && state.down) throw new Error('Network request failed')
    if (!isBuild(url)) return real(url, init)
    seen.push(u.pathname)
    if (!u.pathname.startsWith('/swap/v3')) return real(url, init)
    return answer ? answer(u) : real(String(url).replace('/swap/v3', '/swap/v2'), init)
  }
  return state
}
const MOVED = { jupiter: { host: 'api.jup.ag', version: 3 }, minVersion: '0.0.0' }

test('host: a move to another API version reaches every call without a new install, and outlives the service', async () => {
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => (w.appConfig = MOVED) })
  const jup = v3()
  assert.equal((await quote(ctx)).legs.length, 1)
  assert.equal(disk.get('app-config:answer'), '{"host":"api.jup.ag","version":3}', 'only the two checked words are kept')
  jup.down = true
  await restart(ctx)
  assert.equal((await quote(ctx)).legs.length, 1)
  assert.deepEqual([...new Set(jup.seen)], ['/swap/v3/build'])
})

const SELL = (ctx) => async () => {
  const sell = await load(ctx, 'features/sell/util/sell.ts')
  const q = await sell.quoteSale(ctx.wallet.account.address, MINT('aapl'), { assetId: null, name: 'Apple', symbol: 'AAPLx', price: null }, { kind: 'percent', percent: 50 }, ctx.wallet)
  return sell.sellToken(q, ctx.wallet)
}
for (const [what, answer] of [
  ['is gone', () => new Response('', { status: 404 })],
  ['is gone for good', () => new Response('{"error":"gone"}', { status: 410 })],
  ['fails', () => new Response('', { status: 503 })],
  ['cannot be reached', () => Promise.reject(new Error('Network request failed'))],
  ['speaks another language', () => new Response('{"route":{}}', { status: 200 })],
  ['builds another transaction version', () => new Response('{"outAmount":"1","swapInstruction":{},"transactionVersion":1}', { status: 200 })],
  ['wants other parameters', () => new Response('{"error":"taker is not a known parameter"}', { status: 400 })],
])
  test('host: our service names a version that ' + what + ': the built-in address is asked instead, a basket is bought and a sale goes through', async () => {
    const ctx = await setup({ worldTweaks: (w) => ((w.appConfig = { ...MOVED, minVersion: '9999.9999.9999' }), (w.hold[w.mintOf('aapl')] = 200_000_000n)) })
    const jup = v3(answer)
    assert.match((await SELL(ctx)()).legs[0].status, /^(signed|sent|confirmed)$/)
    assert.equal(jup.seen.filter((p) => p.startsWith('/swap/v3')).length, 1, 'the dead address is asked once, not before every call')
    assert.equal((await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)).skipped.length, 0)
  })

test('stop: the word of our service that this version is too old is never kept, so it ends with the next start', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.appConfig = { jupiter: { host: 'api.jup.ag', version: 2 }, minVersion: '9999.0.0' }) })
  const config = () => load(ctx, 'features/shelf/data-access/app-config.ts')
  const c = await config()
  assert.equal(c.updateNeeded(await c.loadConfig()), true)
  assert.equal(disk.get('app-config:answer'), undefined)
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => (String(url).endsWith('/api/app') ? Promise.reject(new Error('down')) : real(url, init))
  await restart(ctx)
  const later = await config()
  assert.equal(later.updateNeeded(await later.loadConfig()), false)
})

test('stop: an answer of any size leaves at most the two checked words on the phone', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.appConfig = { ...MOVED, junk: 'x'.repeat(200_000), jupiter: { host: 'api.jup.ag', version: 3, more: 'y'.repeat(200_000) } }) })
  await (await load(ctx, 'features/shelf/data-access/app-config.ts')).loadConfig()
  assert.equal(disk.get('app-config:answer'), '{"host":"api.jup.ag","version":3}')
})

test('host: with no answer from the service and nothing saved, the built-in address is used', async () => {
  const ctx = await setup({ habits: ONE })
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => (new URL(String(url)).pathname === '/api/app' ? new Response('oops', { status: 502 }) : real(url, init))
  assert.equal((await quote(ctx)).legs.length, 1)
  assert.ok(builds(ctx).every((c) => c.url.startsWith('https://api.jup.ag/swap/v2/')))
})

test('request: every question is a GET with no key in it, for version 0, a fixed route and the slippage the verifier expects', async () => {
  const ctx = await setup()
  const inits = []
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => (isBuild(url) && inits.push(init), real(url, init))
  await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  assert.equal(inits.length, 3, 'one call a leg: the service sent the way back, and nothing is asked after the review')
  for (const i of inits) assert.deepEqual([i.method, i.headers, i.body, i.redirect], [undefined, undefined, undefined, 'error'])
  for (const q of ctx.world.capture.quote) {
    assert.deepEqual([q.transactionVersion, q.dynamicSwap, q.slippageBps, q.computeUnitPricePercentile, q.taker], ['0', 'false', '100', 'high', ctx.wallet.account.address])
    for (const never of ['platformFeeBps', 'feeAccount', 'tipAmount', 'payer', 'destinationTokenAccount', 'nativeDestinationAccount', 'perHopSlippage']) assert.ok(!(never in q), never)
  }
})

// ---------- the version and the update ----------

test('update: the version the app sends is the one in app.json, and the service knows it trades on V2', async () => {
  const ctx = await setup()
  const { APP_VERSION, olderThan } = await load(ctx, 'features/shelf/util/version.ts')
  assert.equal(APP_VERSION, JSON.parse(readFileSync(path.join(SRC, '../app.json'), 'utf8')).expo.version)
  assert.equal(serverOlder(APP_VERSION, FIRST_V2_APP), false)
  await quote(ctx)
  const asked = ctx.world.calls.filter((c) => c.url.includes('/api/basket'))
  assert.ok(asked.length && asked.every((c) => new URL(c.url).searchParams.get('app') === APP_VERSION))
  assert.deepEqual(['0.4.9', '0.5.0', '0.5.1', '0.10.0'].map((v) => olderThan(v, '0.5.0')), [true, false, false, false])
  for (const junk of [null, undefined, '', '9', 'v9.9.9', '9.9.9.9', {}]) assert.equal(olderThan('0.5.0', junk), false, String(junk))
})

test('update: only a clear newer minimum asks for an update', async () => {
  const ctx = await setup()
  const { readConfig, updateNeeded } = await load(ctx, 'features/shelf/data-access/app-config.ts')
  const needed = (minVersion) => updateNeeded(readConfig({ minVersion }))
  assert.deepEqual(['0.5.0', '0.0.0', '0.5.1', '0.6.0', '1.0.0'].map(needed), [false, false, true, true, true])
  for (const junk of [null, undefined, 9, 'https://evil.example', '9.9']) assert.equal(needed(junk), false, String(junk))
})

test('update: the words for an installed v0.4.0 pass its error filter unchanged', async () => {
  const ctx = await setup()
  const { friendlyError } = await load(ctx, 'features/shell/util/friendly-error.ts')
  assert.equal(friendlyError(Object.assign(new Error(UPDATE), { status: 426 })), UPDATE)
})

// ---------- Jupiter's request limit ----------

// The keyless limit as measured on 2 January 2027: five calls in any ten seconds, every answer carrying what is left and when the next call opens, by Jupiter's clock.
function limited({ perWindow = 5, skew = 0, headers = true } = {}) {
  const real = globalThis.fetch
  const sent = []
  const stats = { refused: 0, sent }
  globalThis.fetch = async (url, init) => {
    if (!isBuild(url)) return real(url, init)
    const now = clock.now
    const inWindow = sent.filter((t) => now - t < 10_000)
    const over = inWindow.length >= perWindow
    if (!over) sent.push(now)
    else stats.refused++
    const res = over ? new Response('{}', { status: 429 }) : await real(url, init)
    if (headers) {
      const oldest = over ? inWindow[0] : (inWindow[0] ?? now)
      res.headers.set('date', new Date(now + skew).toUTCString())
      res.headers.set('x-ratelimit-remaining', String(over ? 0 : perWindow - inWindow.length - 1))
      res.headers.set('x-ratelimit-reset', String(Math.ceil((oldest + 10_000 + skew) / 1000)))
    }
    return res
  }
  return stats
}
const FIVE = [['nflx', 200], ['aapl', 200], ['tsla', 200], ['msft', 200], ['nvda', 200]]

for (const [label, skew, own] of [['', 0, false], [', the way back measured by the app', 0, true], [' on a phone whose clock is two days off, slow', 2 * 86_400_000, true], [' on a phone whose clock is two days off, fast', -2 * 86_400_000, true]])
  test('limit: a five-company basket is priced, proven and bought under five calls in ten seconds, without one refusal' + label, async () => {
    const ctx = await setup({ habits: FIVE, budget: 25_000_000, worldTweaks: (w) => Object.values(w.shelf).forEach((l) => (l.roundTripPct = own ? null : 0.5)) })
    const stats = limited({ skew })
    const from = clock.now
    const legs = []
    const q = await ctx.app.buy.quoteBasket(planOf(ctx.app), ctx.wallet.account.address, ctx.wallet, (p) => legs.push([p.n, p.of]))
    const priced = clock.now - from
    assert.deepEqual(q.dropped, [])
    assert.equal(q.legs.length, 5)
    const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
    await ctx.app.orders.settleOrder(res.order.id)
    assert.ok(Object.values(legStates()).every((s) => s === 'confirmed'))
    assert.equal(stats.refused, 0, 'the app waited instead of being refused')
    for (const t of stats.sent) assert.ok(stats.sent.filter((x) => x >= t && x - t < 10_000).length <= 5)
    assert.equal(stats.sent.length, own ? 10 : 5)
    assert.ok(priced < (own ? 30_000 : 1_000), 'priced in ' + priced + ' ms')
    assert.deepEqual(legs, q.legs.map((_, i) => [i + 1, q.legs.length]), 'the screen is told of every leg once')
  })

test('limit: a refused call is asked again when Jupiter says a place opens, and the basket still completes', async () => {
  const ctx = await setup({ habits: FIVE, budget: 25_000_000 })
  const stats = limited()
  // Someone else on the same connection has used the window up.
  for (let i = 0; i < 5; i++) stats.sent.push(clock.now)
  const q = await quote(ctx)
  assert.deepEqual(q.dropped, [])
  assert.ok(stats.refused >= 1)
})

test('limit: refused without any headers, the app backs off on its own and completes', async () => {
  const ctx = await setup({ habits: ONE })
  const real = globalThis.fetch
  let left = 2
  globalThis.fetch = async (url, init) => (isBuild(url) && left-- > 0 ? new Response('{}', { status: 429 }) : real(url, init))
  const from = clock.now
  assert.equal((await quote(ctx)).legs.length, 1)
  assert.ok(clock.now - from >= 3_000)
})

test('limit: a reset time an hour away, or in the past, holds the app 12 seconds at most, and a little of its own', async () => {
  for (const reset of [3600, -3600]) {
    const ctx = await setup({ habits: ONE })
    const real = globalThis.fetch
    let first = true
    globalThis.fetch = async (url, init) => {
      if (!isBuild(url) || !first) return real(url, init)
      first = false
      return new Response('{}', { headers: { date: new Date(clock.now).toUTCString(), 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.floor(clock.now / 1000) + reset) }, status: 429 })
    }
    const from = clock.now
    assert.equal((await quote(ctx)).legs.length, 1)
    assert.ok(clock.now - from <= 16_000, 'waited ' + (clock.now - from))
  }
})

const BUSY = { message: 'Jupiter is limiting price checks from your connection right now, so nothing was bought or sold. Try again in a minute.' }
// Jupiter refuses everything once n swaps were handed out.
function busyAfter(n) {
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => (isBuild(url) && n-- <= 0 ? new Response('{}', { status: 429 }) : real(url, init))
}

for (const n of [0, 1, 2])
  test('limit: refused for good after ' + n + ' answers, the quote stops and says so, and no company is dropped for it', async () => {
    const ctx = await setup()
    busyAfter(n)
    await assert.rejects(quote(ctx), BUSY)
    assert.equal(opened(ctx), 0)
    assert.deepEqual(diskOrders(), [])
  })

test('limit: what was priced before Jupiter shut the door is kept for the next try, for a minute and for the same wallet', async () => {
  for (const [age, asked] of [[60_000 - 1, 1], [60_000, 3]]) {
    const ctx = await setup()
    const clean = globalThis.fetch
    const from = clock.now
    busyAfter(2)
    await assert.rejects(quote(ctx), BUSY)
    assert.ok(clock.now - from < 59_000, 'gave up after ' + (clock.now - from))
    globalThis.fetch = clean
    const before = ctx.world.capture.quote.length
    clock.now = from + age
    const q = await quote(ctx)
    assert.equal(ctx.world.capture.quote.length - before, asked, 'after ' + age)
    assert.equal(q.legs.length, 3)
    assert.equal(q.at, Math.min(...q.legs.map((l) => l.at)), 'the review is as old as its oldest price')
  }
  const ctx = await setup()
  const clean = globalThis.fetch
  busyAfter(2)
  await assert.rejects(quote(ctx), BUSY)
  globalThis.fetch = clean
  const before = ctx.world.capture.quote.length
  const other = await makeWallet(ctx.world)
  const q = await ctx.app.buy.quoteBasket(planOf(ctx.app), other.account.address, other)
  assert.equal(ctx.world.capture.quote.length - before, 3, "another wallet's swaps are never offered")
  assert.ok(q.legs.every((l) => l.txBase64))
})

test('limit: nothing of an approved basket, retry or sale depends on Jupiter any more', async () => {
  const ctx = await setup({ worldTweaks: (w) => ((w.cfg('aapl').fate = 'fail'), (w.hold[w.mintOf('tsla')] = 200_000_000n)) })
  const sell = await load(ctx, 'features/sell/util/sell.ts')
  const q = await quote(ctx)
  const clean = globalThis.fetch
  busyAfter(0)
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  assert.deepEqual(res.skipped, [])
  await ctx.app.orders.settleOrder(res.order.id)
  globalThis.fetch = clean
  ctx.world.cfg('aapl').fate = 'confirm'
  const review = await ctx.app.buy.quoteRetry(ctx.app.orders.getOrders()[0], ['aapl'], ctx.wallet)
  const sale = await sell.quoteSale(ctx.wallet.account.address, MINT('tsla'), { assetId: null, name: 'Tesla', symbol: 'TSLAx', price: null }, { kind: 'percent', percent: 50 }, ctx.wallet)
  busyAfter(0)
  assert.deepEqual((await ctx.app.buy.retryLegs(res.order.id, ctx.wallet, review)).skipped, [])
  assert.match((await sell.sellToken(sale, ctx.wallet)).legs[0].status, /^(signed|sent|confirmed)$/)
})

for (const [what, answer, said] of [
  ['answers 500', () => new Response('{"error":"internal"}', { status: 500 }), /^Jupiter is not answering right now/],
  ['times out', () => Promise.reject(Object.assign(new Error('late'), { name: 'TimeoutError' })), /^Jupiter did not answer in time/],
  ['cannot be reached', () => Promise.reject(new Error('Network request failed')), /^Could not reach Jupiter/],
])
  test('down: Jupiter ' + what + ' on any call of a review: the review stops and says that, no company is dropped and none is called unsellable', async () => {
    for (const n of [0, 1, 2, 3]) {
      const ctx = await setup({ worldTweaks: (w) => Object.values(w.shelf).forEach((l) => (l.roundTripPct = null)) })
      const real = globalThis.fetch
      let left = n
      globalThis.fetch = async (url, init) => (isBuild(url) && left-- <= 0 ? answer() : real(url, init))
      await assert.rejects(quote(ctx), (e) => said.test(e.message) && !/route/.test(e.message), 'call ' + n)
      const { quoteBuy } = await load(ctx, 'features/shelf/util/buy.ts')
      left = n % 2
      await assert.rejects(quoteBuy(2, 'USDC', MINT('aapl'), ctx.wallet.account.address), (e) => said.test(e.message))
      assert.equal(opened(ctx), 0)
    }
  })

test('limit: a single buy, its way back, a retry and a sale say Jupiter is busy, never that there is no route', async () => {
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => ((w.cfg('aapl').fate = 'fail'), (w.hold[w.mintOf('aapl')] = 200_000_000n), (w.shelf.aapl.roundTripPct = null)) })
  const owner = ctx.wallet.account.address
  const { quoteBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const { quoteSale } = await load(ctx, 'features/sell/util/sell.ts')
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  const clean = globalThis.fetch
  for (const n of [0, 1]) {
    globalThis.fetch = clean
    busyAfter(n)
    await assert.rejects(quoteBuy(2, 'USDC', MINT('aapl'), owner), BUSY)
    globalThis.fetch = clean
    busyAfter(n)
    await assert.rejects(retry(ctx, res.order.id), BUSY)
  }
  globalThis.fetch = clean
  busyAfter(0)
  await assert.rejects(quoteSale(owner, MINT('aapl'), { assetId: null, name: 'Apple', symbol: 'AAPLx', price: null }, { kind: 'percent', percent: 50 }, ctx.wallet), BUSY)
})

// ---------- what the app puts together ----------

const transfer = (ctx, lamports = 1_000_000) => toWire({ programAddress: SYSTEM, data: Uint8Array.from([...le(2, 4), ...le(lamports, 8)]), accounts: [{ address: ctx.wallet.account.address, role: WS }, { address: STRANGER, role: W }] })
const budgetIx = (data) => ({ programId: COMPUTE, accounts: [], data: b64(data) })
// Rewrites the arguments of the route in place.
const route = (body, change) => {
  const data = Buffer.from(body.swapInstruction.data, 'base64')
  return { ...body, swapInstruction: { ...body.swapInstruction, data: b64(change(data) ?? data) } }
}

// [what a hostile Jupiter answer does, the change, why it is refused]
const HOSTILE = [
  ['adds a tip', (b, ctx) => ({ ...b, tipInstruction: transfer(ctx) }), /calls a program it should not call/],
  ['adds a transfer after the swap', (b, ctx) => ({ ...b, otherInstructions: [transfer(ctx)] }), /calls a program it should not call/],
  ['adds a transfer before the swap', (b, ctx) => ({ ...b, setupInstructions: [...b.setupInstructions, transfer(ctx)] }), /calls a program it should not call/],
  ['hands the USDC account to someone else', async (b, ctx) => ({ ...b, otherInstructions: [toWire({ programAddress: TOKEN, data: Uint8Array.from([6, 2, 1, ...kit.getAddressEncoder().encode(STRANGER)]), accounts: [{ address: await ataOf(ctx.wallet.account.address, TOKEN, USDC), role: W }, { address: ctx.wallet.account.address, role: WS }] })] }), /token instruction it should not have/],
  ['closes the USDC account as cleanup', async (b, ctx) => ({ ...b, cleanupInstruction: toWire({ programAddress: TOKEN, data: Uint8Array.from([9]), accounts: [{ address: await ataOf(ctx.wallet.account.address, TOKEN, USDC), role: W }, { address: ctx.wallet.account.address, role: W }, { address: ctx.wallet.account.address, role: WS }] }) }), /closes an account/],
  ['runs an unknown program after the swap, with the wallet as its signer', (b, ctx) => ({ ...b, otherInstructions: [toWire({ programAddress: STRANGER, data: Uint8Array.from([1]), accounts: [{ address: ctx.wallet.account.address, role: WS }] })] }), /calls a program it should not call/],
  ['runs an unknown program before the swap', (b, ctx) => ({ ...b, setupInstructions: [...b.setupInstructions, toWire({ programAddress: STRANGER, data: Uint8Array.from([1]), accounts: [{ address: ctx.wallet.account.address, role: WS }] })] }), /calls a program it should not call/],
  ['needs a second signature', (b) => ({ ...b, swapInstruction: { ...b.swapInstruction, accounts: [...b.swapInstruction.accounts, { pubkey: STRANGER, isSigner: true, isWritable: false }] } }), /signature from someone other than you/],
  ['brings its own compute limit', (b) => ({ ...b, computeBudgetInstructions: [budgetIx([2, ...le(1_400_000, 4)])] }), /compute budget instruction/],
  ['brings a compute limit next to the price', (b) => ({ ...b, computeBudgetInstructions: [...b.computeBudgetInstructions, budgetIx([2, ...le(1_400_000, 4)])] }), /compute budget instruction/],
  ['hides a transfer in the compute budget', (b, ctx) => ({ ...b, computeBudgetInstructions: [transfer(ctx)] }), /compute budget instruction/],
  ['hides a compute budget instruction among the others', (b) => ({ ...b, otherInstructions: [budgetIx([1, ...le(262_144, 4)])] }), /compute budget instruction/],
  ['is for a version 1 transaction', (b) => ({ ...b, transactionVersion: 1 }), /not a version 0 transaction/],
  ['does not say its version', (b) => ({ ...b, transactionVersion: undefined }), /not a version 0 transaction/],
  ['takes a platform fee', (b) => route(b, (d) => void d.writeUInt16LE(5, 26)), /takes a platform fee/],
  ['takes a platform fee only the high byte shows', (b) => route(b, (d) => void d.writeUInt16LE(256, 26)), /takes a platform fee/],
  ['keeps what a better price pays', (b) => route(b, (d) => void d.writeUInt16LE(10_000, 28)), /part of a better price/],
  ['allows more slippage than asked', (b) => route(b, (d) => void d.writeUInt16LE(5_000, 24)), /slippage is not what was asked/],
  ['spends more than asked', (b) => route(b, (d) => void d.writeBigUInt64LE(d.readBigUInt64LE(8) + 1n, 8)), /spends a different amount/],
  ['promises less than the quote', (b) => route(b, (d) => void d.writeBigUInt64LE(d.readBigUInt64LE(16) - 1n, 16)), /returns a different amount than the quote/],
  ['has bytes after the route', (b) => route(b, (d) => Buffer.concat([d, Buffer.from([1, 0, 0, 0])])), /bytes nobody asked for/],
  ['uses the route with an attestation', (b) => route(b, (d) => Buffer.concat([Buffer.from('a0752c34dc4d5140', 'hex'), d.subarray(8)])), /not a plain Jupiter route/],
  ['uses shared accounts', (b) => route(b, (d) => Buffer.concat([Buffer.from('d19853937cfed8e9', 'hex'), d.subarray(8)])), /not a plain Jupiter route/],
  ['runs another program', (b) => ({ ...b, swapInstruction: { ...b.swapInstruction, programId: STRANGER } }), /calls a program it should not call/],
  ['pays another account', (b) => ({ ...b, swapInstruction: { ...b.swapInstruction, accounts: b.swapInstruction.accounts.map((a, i) => (i === 2 ? { ...a, pubkey: STRANGER } : a)) } }), /into your own account/],
  ['names another account as the destination', (b) => ({ ...b, swapInstruction: { ...b.swapInstruction, accounts: b.swapInstruction.accounts.map((a, i) => (i === 7 ? { ...a, pubkey: STRANGER } : a)) } }), /different account than the one it shows/],
  ['does not fit in one transaction', (b) => ({ ...b, swapInstruction: { ...b.swapInstruction, accounts: [...b.swapInstruction.accounts, ...Array.from({ length: 40 }, (_, i) => ({ pubkey: kit.getBase58Decoder().decode(new Uint8Array(32).fill(100 + i)), isSigner: false, isWritable: false }))] } }), /does not fit in one transaction/],
  ['has no instructions', (b) => ({ ...b, setupInstructions: undefined }), /instructions could not be read/],
  ['has no blockhash', (b) => ({ ...b, blockhashWithMetadata: undefined }), /instructions could not be read/],
  ['names an account that is not an address', (b) => ({ ...b, swapInstruction: { ...b.swapInstruction, accounts: [{ pubkey: 'x', isSigner: false, isWritable: false }] } }), /instructions could not be read/],
]
const KINDS = {
  basket: async (ctx) => {
    const q = await quote(ctx)
    const d = q.dropped.find((x) => x.assetId === 'aapl')
    if (d) throw new Error(d.reason)
    return q
  },
  'single buy': async (ctx) => (await load(ctx, 'features/shelf/util/buy.ts')).quoteBuy(2, 'USDC', MINT('aapl'), ctx.wallet.account.address),
  sale: async (ctx) => (await load(ctx, 'features/sell/util/sell.ts')).quoteSale(ctx.wallet.account.address, MINT('aapl'), { assetId: null, name: 'Apple', symbol: 'AAPLx', price: null }, { kind: 'percent', percent: 50 }, ctx.wallet),
}
// aapl is the bent token. In a basket the S&P leg stays honest, so the refusal is that leg's own.
const bent = (ctx, change) => onBuild((body) => (body.inputMint === MINT('aapl') || body.outputMint === MINT('aapl') ? change(body, ctx) : body))
const world = (habits = ONE) => setup({ habits, worldTweaks: (w) => (w.hold[w.mintOf('aapl')] = 200_000_000n) })

for (const [what, change, why] of HOSTILE)
  test('assembled: an answer that ' + what + ' is refused in a basket, a single buy and a sale', async () => {
    for (const [kind, ask] of Object.entries(KINDS)) {
      const ctx = await world()
      bent(ctx, change)
      await assert.rejects(ask(ctx), why, kind)
      assert.equal(opened(ctx), 0)
    }
  })

test('assembled: the same three, left alone, are quoted, so the refusals above can only come from the change', async () => {
  for (const ask of Object.values(KINDS)) {
    const ctx = await world()
    bent(ctx, (b) => b)
    assert.ok(await ask(ctx))
  }
})

test('assembled: a hostile swap put into an honest review never reaches the wallet, basket, retry and sale', async () => {
  for (const [what, change, why] of HOSTILE.filter(([w]) => /adds a tip|spends more|second signature|better price|unknown program after/.test(w))) {
    const ctx = await world([['nflx', 200], ['aapl', 150]])
    const q = await quote(ctx)
    const sell = await load(ctx, 'features/sell/util/sell.ts')
    const s = await KINDS.sale(ctx)
    bent(ctx, change)
    const swapped = { ...q, legs: await Promise.all(q.legs.map(async (l) => (l.assetId === 'aapl' ? { ...l, txBase64: (await builtSwap(ctx, MINT('aapl'), l.micros)).txBase64 } : l))) }
    const res = await ctx.app.buy.buyBasket(swapped, ctx.wallet)
    assert.match(res.skipped.find((x) => x.assetId === 'aapl').reason, why, what)
    assert.ok(!ctx.wallet.calls.sign.flat().includes('aapl'), what)
    const J = await load(ctx, 'features/basket/util/jupiter.ts')
    const { body } = await J.askJupiter({ amount: s.rawIn, inputMint: MINT('aapl'), outputMint: USDC, taker: s.owner })
    const before = opened(ctx)
    await assert.rejects(sell.sellToken({ ...s, txBase64: J.assemble(body, s.owner).txBase64 }, ctx.wallet), why, what)
    assert.equal(opened(ctx), before)
  }
})

const decode = (b) => kit.getCompiledTransactionMessageDecoder().decode(kit.getTransactionDecoder().decode(kit.getBase64Encoder().encode(b)).messageBytes)

test('assembled: a compute unit price past the fee cap is lowered to it, one under it is kept, and the limit follows the route length', async () => {
  const ctx = await setup()
  const { askJupiter, assemble } = await load(ctx, 'features/basket/util/jupiter.ts')
  const { verifyBuySwap, MAX_PRIORITY_LAMPORTS } = await load(ctx, 'features/basket/util/verify-swap.ts')
  const owner = ctx.wallet.account.address
  const { body } = await askJupiter({ amount: 2_000_000n, inputMint: USDC, outputMint: MINT('aapl'), taker: owner })
  const made = async (price, steps = 1) => {
    const { txBase64 } = assemble({ ...body, computeBudgetInstructions: price === null ? [] : [budgetIx([3, ...le(price, 8)])], routePlan: Array(steps).fill(body.routePlan[0]) }, owner)
    const [limit, unit] = decode(txBase64).instructions.map((ix) => Buffer.from(ix.data))
    const { priorityLamports } = await verifyBuySwap({ txBase64, owner, outMint: MINT('aapl'), micros: 2_000_000, outAmount: body.outAmount, rpc: (await load(ctx, 'features/wallet/data-access/mainnet-rpc.ts')).mainnetRpc })
    return [limit.readUInt32LE(1), unit.readBigUInt64LE(1), priorityLamports]
  }
  assert.deepEqual(await made(1000n), [350_000, 1000n, 350])
  assert.deepEqual(await made(null), [350_000, 0n, 0])
  assert.deepEqual(await made(57_142n), [350_000, 57_142n, MAX_PRIORITY_LAMPORTS])
  for (const huge of [57_143n, 10_000_000_000n, 2n ** 64n - 1n]) assert.deepEqual(await made(huge), [350_000, 57_142n, MAX_PRIORITY_LAMPORTS])
  assert.deepEqual(await made(0n, 3), [650_000, 0n, 0])
  assert.deepEqual(await made(0n, 20), [1_400_000, 0n, 0])
})

// Jupiter says what each lookup table holds. The network uses what the table really holds.
const tables = (addresses) => {
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const req = init?.body ? JSON.parse(init.body) : {}
    if (req.method !== 'getMultipleAccounts' || !req.params[0].includes(TABLE)) return real(url, init)
    const info = { addresses, deactivationSlot: '18446744073709551615', lastExtendedSlot: '1', lastExtendedSlotStartIndex: 0 }
    const value = [{ data: { parsed: { info, type: 'lookupTable' }, program: 'address-lookup-table', space: 120 }, executable: false, lamports: 1, owner: 'AddressLookupTab1e1111111111111111111111111', space: 120 }]
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: req.id, result: { context: { slot: 1000 }, value } }), { headers: { 'content-type': 'application/json' } })
  }
}
test('lookup tables: what Jupiter says a table holds is not believed, the chain is read, and an honest table passes', async () => {
  for (const [label, held, why] of [
    ['honest', (real) => real, null],
    ['the stock account is really a stranger', (real) => [real[0], STRANGER], /into your own account|wrong address/],
    ['the two accounts are really the other way round', (real) => [real[1], real[0]], /into your own account|wrong address/],
    ['shorter than Jupiter says', (real) => [real[0]], /lookup table it uses could not be read/],
  ]) {
    const ctx = await world()
    const owner = ctx.wallet.account.address
    const real = [await ataOf(owner, TOKEN, USDC), await ataOf(owner, 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', MINT('aapl'))]
    tables(held(real))
    onBuild((body) => (body.outputMint === MINT('aapl') ? { ...body, addressesByLookupTableAddress: { [TABLE]: real } } : body))
    if (why) await assert.rejects(KINDS['single buy'](ctx), why, label)
    else assert.equal(decode((await KINDS['single buy'](ctx)).txBase64).addressTableLookups.length, 1, label)
    assert.equal(opened(ctx), 0)
  }
})

test('fees in dollars: the SOL price comes from our service or the cost is shown in SOL, and Jupiter is never asked for it', async () => {
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => ((w.solPrice = null), (w.cfg('aapl').fate = 'fail')) })
  const without = await quote(ctx)
  assert.deepEqual([without.cost.solUsdMicros, without.cost.totalMicros, without.cost.pctOfBasket], [null, null, null])
  assert.ok(without.cost.totalLamports > 0)
  const res = await ctx.app.buy.buyBasket(without, ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal((await ctx.app.buy.quoteRetry(ctx.app.orders.getOrders()[0], ['aapl'], ctx.wallet)).cost.solUsdMicros, null)
  const priced = await setup({ habits: ONE, worldTweaks: (w) => (w.solPrice = 57.4) })
  assert.equal((await quote(priced)).cost.solUsdMicros, 57_400_000)
  for (const c of [ctx, priced]) assert.ok(c.world.capture.quote.every((q) => !q.inputMint.startsWith('So1')))
  const sale = await world()
  const sell = await load(sale, 'features/sell/util/sell.ts')
  const of = (solPrice) => sell.quoteSale(sale.wallet.account.address, MINT('aapl'), { assetId: null, name: 'Apple', symbol: 'AAPLx', price: null, solPrice }, { kind: 'percent', percent: 50 }, sale.wallet)
  assert.deepEqual([(await of(null)).solUsdMicros, (await of(57.4)).solUsdMicros], [null, 57_400_000])
  assert.equal(sale.world.capture.quote.length, 2, 'one call a sale')
})

test('way back: what our service measured is used and over 2% refused; without it the app measures, exactly 2% is bought, and the review shows it', async () => {
  for (const [pct, kept] of [[2, true], [2.01, false]]) {
    const told = await setup({ habits: ONE, worldTweaks: (w) => (w.shelf.aapl.roundTripPct = pct) })
    const q = await quote(told)
    assert.equal(q.legs.some((l) => l.assetId === 'aapl'), kept)
    assert.equal(told.world.capture.quote.filter((x) => x.outputMint === USDC).length, 0)
    if (kept) assert.equal(q.legs[0].roundTripPct, 2)
  }
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => ((w.shelf.aapl.roundTripPct = null), (w.cfg('aapl').sellRate = 0.9799)) })
  assert.match((await quote(ctx)).dropped.find((d) => d.assetId === 'aapl').reason, /straight back would lose 2\.0%, over the 2% limit/)
  ctx.world.cfg('aapl').sellRate = 0.98
  const q = await quote(ctx)
  assert.equal(q.legs.find((l) => l.assetId === 'aapl').roundTripPct, 2)
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => (isBuild(url) && String(url).includes('inputMint=' + MINT('aapl')) ? new Response(JSON.stringify({ error: 'No routes found' }), { status: 400 }) : real(url, init))
  assert.match((await quote(ctx)).dropped.find((d) => d.assetId === 'aapl').reason, /no route to sell this stock back/)
})

test('route bytes: the harness builds the same layout the live answers have', () => {
  // The live answer for 5 USDC of NFLXx on 2 January 2027, one RaydiumClmmV2 step.
  const live = Buffer.from('bb64facc31c4af14404b4c000000000067360c0000000000640000000000010000002810270001', 'hex')
  assert.deepEqual(Buffer.from(routeData(5_000_000, 800_359)), live)
})
