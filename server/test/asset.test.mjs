import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { getAsset } from '../lib/asset.js'
import { buyer } from '../lib/countries.js'
import { PRICES, RPC, jupiterPrice, mint, rpc, stubFetch } from './_stub.mjs'

let stub
const realNow = Date.now
let skew = 0
// The SOL price is cached for 30 seconds: each case moves the clock past it.
const later = () => {
  const t = (skew += 61_000)
  Date.now = () => realNow() + t
}
afterEach(() => {
  stub?.restore()
  Date.now = realNow
})

const XSTOCK = 'XsEH7wWfJJu2ZT3UCFeVfALnVA6CP5ur7Ee11KmzVpL'
const ONDO = 'g4KnPrxPLeeKkwvDmZFMtYQPM64eHeShbD55vK6ondo'
const SPLIT = { multiplier: '1', newMultiplier: '10', newMultiplierEffectiveTimestamp: 1763337300 }
const KE = buyer({ headers: { 'x-vercel-ip-country': 'KE' }, query: {} })
const token = (id, m, issuer) => ({ id, symbol: id, name: id, platforms: { solana: m }, issuer_details: { name: issuer } })
const row = (address, price, reserve) => ({ attributes: { address, symbol: 'T', decimals: 8, price_usd: String(price), total_reserve_in_usd: String(reserve) } })

const routes = (id, x, o, accounts, price = 64.46) => [
  [RPC, rpc(accounts)],
  [new RegExp('/rwas/' + id + '\\?tokens=true'), () => ({
    id, name: id, symbol: 'nflx', asset_type: 'stock', tokenized_market_data: { current_price: price, last_updated: '2026-12-23T10:00:00Z' },
    tokens: [token('nflxx', x, 'xStocks'), token('nflxon', o, 'Ondo Finance')],
  })],
  [new RegExp('/rwas/' + id + '/market_chart'), () => ({ tokenized_prices: [] })],
  [/onchain\/networks\/solana\/tokens\/multi\//, () => ({ data: [row(x, 646.31, 60000), row(o, 300.1, 60000)] })],
  [PRICES, jupiterPrice([o])],
]

test('issuer prices are per share and a stale unroutable pool carries no premium', async () => {
  stub = stubFetch(routes('netflix', XSTOCK, ONDO, { [XSTOCK]: mint(8, SPLIT), [ONDO]: mint(9, SPLIT) }))
  const a = await getAsset('netflix', KE)
  const x = a.issuers.find((i) => i.mint === XSTOCK)
  const o = a.issuers.find((i) => i.mint === ONDO)
  assert.equal(x.multiplier, 10)
  assert.ok(Math.abs(x.price - 64.631) < 1e-9, 'raw 646.31 over 10 shares')
  assert.ok(Math.abs(x.premiumPct - ((64.631 - 64.46) / 64.46) * 100) < 1e-9)
  assert.equal(x.routable, true)
  assert.equal(x.decimals, 8)
  assert.equal(a.best, XSTOCK)
  assert.ok(Math.abs(o.price - 30.01) < 1e-9)
  assert.equal(o.routable, false)
  assert.equal(o.premiumPct, null, 'no route, no premium')
})

test('Jupiter busy or down is not "no route": a pool near the reference stays, one far from it goes, and the next answer decides', async () => {
  for (const [id, answer] of [['mcdonald-s', { status: 429, body: {} }], ['costco', { status: 500, body: {} }]]) {
    later()
    const [x, o] = ['Xbusy' + id.slice(0, 3), 'Obusy' + id.slice(0, 3)]
    const base = routes(id, x, o, { [x]: mint(8, SPLIT), [o]: mint(9, SPLIT) })
    stub = stubFetch([[PRICES, () => answer], ...base])
    const busy = await getAsset(id, KE)
    assert.deepEqual(busy.issuers.map((i) => [i.mint, i.routable]), [[x, true], [o, false]], id)
    assert.equal(busy.best, x)
    stub.restore()
    stub = stubFetch([[PRICES, jupiterPrice([x, o])], ...base])
    const said = await getAsset(id, KE)
    assert.ok(said.issuers.every((i) => !i.routable), 'a clear answer is used at once')
    stub.restore()
  }
})

test('one Jupiter call covers every issuer, repeats nothing for 30 seconds, and sends the key only to Jupiter', async () => {
  later()
  process.env.JUPITER_API_KEY = 'test-key'
  try {
    stub = stubFetch(routes('coca-cola', 'Xko', 'Oko', { Xko: mint(8, SPLIT), Oko: mint(9, SPLIT) }))
    await getAsset('coca-cola', KE)
    await getAsset('coca-cola', KE)
    const asked = stub.calls.filter((c) => c.url.includes('jup.ag'))
    assert.deepEqual(asked.map((c) => new URL(c.url).search), ['?ids=Xko,Oko'])
    assert.equal(asked[0].init.headers['x-api-key'], 'test-key')
    assert.ok(stub.calls.every((c) => c.url.includes('jup.ag') || !JSON.stringify(c.init ?? {}).includes('test-key')))
  } finally {
    delete process.env.JUPITER_API_KEY
  }
})

test('a version that can no longer trade keeps every price and is offered nothing to buy', async () => {
  later()
  stub = stubFetch(routes('visa', 'Xv', 'Ov', { Xv: mint(8, SPLIT), Ov: mint(9, SPLIT) }))
  const now = await getAsset('visa', KE)
  const old = await getAsset('visa', KE, true)
  assert.equal(now.best, 'Xv')
  assert.equal(old.best, null)
  assert.deepEqual(old.issuers, now.issuers)
})

test('an unreadable multiplier gives null price and premium, not the raw price', async () => {
  stub = stubFetch([[RPC, () => ({ status: 503, body: {} })], ...routes('apple', 'DownMintX', 'DownMintO', {}).slice(1)])
  const a = await getAsset('apple', KE)
  for (const i of a.issuers) {
    assert.equal(i.multiplier, null)
    assert.equal(i.price, null)
    assert.equal(i.premiumPct, null)
    assert.equal(i.routable, false)
  }
  assert.equal(a.best, null)
})

test('the single-stock reference is CoinGecko per share with its source, not the Jupiter-derived pool price', async () => {
  stub = stubFetch(routes('netflix', XSTOCK, ONDO, { [XSTOCK]: mint(8, SPLIT), [ONDO]: mint(9, SPLIT) }))
  const a = await getAsset('netflix', KE)
  assert.equal(a.reference.price, 64.46)
  assert.equal(a.reference.source, 'coingecko')
  assert.equal(a.reference.updatedAt, '2026-12-23T10:00:00Z')
  assert.notEqual(a.reference.price, a.issuers.find((i) => i.mint === XSTOCK).price)
})

test('a missing, zero or negative CoinGecko price is no reference, never a pool or Jupiter price', async () => {
  for (const [id, price] of [['nvidia', null], ['tesla', 0], ['microsoft', -5], ['amazon', 'abc']]) {
    stub = stubFetch(routes(id, 'X' + id, 'O' + id, { ['X' + id]: mint(8, SPLIT), ['O' + id]: mint(9, SPLIT) }, price))
    const a = await getAsset(id, KE)
    assert.equal(a.reference.price, null, id)
    assert.equal(a.reference.source, null, id)
    assert.ok(a.issuers.some((i) => i.price > 0 && i.routable), 'a Jupiter-routable price exists and is not used: ' + id)
    stub.restore()
  }
})

const SOL_MINT = 'So11111111111111111111111111111111111111112'
const solRoutes = (answer) => [[/simple\/price\?ids=solana&vs_currencies=usd&include_last_updated_at=true/, () => answer], ...routes('nvidia', 'Xsol', 'Osol', { Xsol: mint(8, SPLIT), Osol: mint(9, SPLIT) })]

test('solReference is CoinGecko SOL in USD with its update time, and no Jupiter call prices SOL', async () => {
  later()
  stub = stubFetch(solRoutes({ solana: { usd: 142.37, last_updated_at: 1766570400 } }))
  const a = await getAsset('nvidia', KE)
  assert.deepEqual(a.solReference, { price: 142.37, source: 'coingecko', at: '2025-12-24T10:00:00.000Z' })
  assert.ok(!stub.calls.some((c) => c.url.includes('jup.ag') && c.url.includes(SOL_MINT)))
})

test('solReference is null for a missing, zero, negative or non-numeric price or time', async () => {
  const bad = [
    {},
    { solana: {} },
    { solana: { usd: null, last_updated_at: 1766570400 } },
    { solana: { usd: 0, last_updated_at: 1766570400 } },
    { solana: { usd: -142, last_updated_at: 1766570400 } },
    { solana: { usd: 'abc', last_updated_at: 1766570400 } },
    { solana: { usd: 142.37 } },
    { solana: { usd: 142.37, last_updated_at: 0 } },
    { solana: { usd: 142.37, last_updated_at: 'soon' } },
  ]
  for (const answer of bad) {
    later()
    stub = stubFetch(solRoutes(answer))
    assert.equal((await getAsset('nvidia', KE)).solReference, null, JSON.stringify(answer))
    stub.restore()
  }
})

test('a failed SOL price call leaves the asset intact with solReference null', async () => {
  later()
  stub = stubFetch(solRoutes({ status: 500, body: {} }))
  const a = await getAsset('nvidia', KE)
  assert.equal(a.solReference, null)
  assert.equal(a.reference.price, 64.46)
  assert.ok(a.issuers.length)
})

test('the SOL price is cached for at most 60 seconds', async () => {
  later()
  stub = stubFetch(solRoutes({ solana: { usd: 142.37, last_updated_at: 1766570400 } }))
  await getAsset('nvidia', KE)
  await getAsset('nvidia', KE)
  assert.equal(stub.calls.filter((c) => c.url.includes('simple/price')).length, 1, 'inside the window it is reused')
  const t = Date.now()
  Date.now = () => t + 61_000
  await getAsset('nvidia', KE)
  assert.equal(stub.calls.filter((c) => c.url.includes('simple/price')).length, 2, 'after 60 seconds it is read again')
})

test('a failed chart call keeps issuers and reference, a failed asset call still throws', async () => {
  const base = routes('chartless', 'Xchart', 'Ochart', { Xchart: mint(8, SPLIT), Ochart: mint(9, SPLIT) })
  stub = stubFetch([[/\/rwas\/chartless\/market_chart/, () => ({ status: 500, body: {} })], ...base])
  const a = await getAsset('chartless', KE)
  assert.deepEqual(a.chart, [])
  assert.equal(a.close, null)
  assert.equal(a.reference.price, 64.46)
  assert.ok(a.issuers.length)
  stub.restore()
  stub = stubFetch([[/\/rwas\/chartless2\?tokens=true/, () => ({ status: 500, body: {} })], ...base])
  await assert.rejects(getAsset('chartless2', KE), /CoinGecko 500/)
})

const onchainDown = (id, handler) => [
  [new RegExp('onchain/networks/solana/tokens/multi/'), handler],
  ...routes(id, 'X' + id, 'O' + id, { ['X' + id]: mint(8, SPLIT), ['O' + id]: mint(9, SPLIT) }),
]

const assertNoPrices = (a) => {
  assert.equal(a.reference.price, 64.46)
  assert.equal(a.issuers.length, 2)
  for (const i of a.issuers) assert.deepEqual([i.price, i.pool, i.premiumPct, i.routable], [null, null, null, false])
  assert.equal(a.best, null)
}

test('a failed onchain call keeps the company and reference, and no issuer is routable or best', async () => {
  stub = stubFetch(onchainDown('onchainfail', () => ({ status: 500, body: {} })))
  assertNoPrices(await getAsset('onchainfail', KE))
  assert.ok(!stub.calls.some((c) => c.url.includes('jup.ag')), 'no quote for an issuer with no price')
})

test('a hung CoinGecko call is aborted by a timeout instead of hanging the asset', async () => {
  const hang = (_m, init) =>
    new Promise((_, reject) => {
      if (!init.signal) return reject(new Error('no timeout signal'))
      init.signal.addEventListener('abort', () => reject(init.signal.reason))
    })
  stub = stubFetch(onchainDown('onchainhung', hang))
  assertNoPrices(await getAsset('onchainhung', KE))
})
