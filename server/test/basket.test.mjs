import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { INDEX_ID, getBasket, parseBasket } from '../lib/basket.js'
import handler from '../api/basket.js'
import { USDC } from '../lib/jupiter.js'
import { buyer } from '../lib/countries.js'
import { JUP, RPC, jupiter, mint, rpc, stubFetch } from './_stub.mjs'

let stub
afterEach(() => stub?.restore())

test('parseBasket accepts a valid basket', () => {
  assert.deepEqual(parseBasket({ ids: 'netflix,apple', micros: '2000000,3000000', index: '1000000' }), {
    ids: ['netflix', 'apple'],
    micros: [2000000, 3000000],
    index: 1000000,
  })
  assert.deepEqual(parseBasket({ ids: '', micros: '', index: '5000000' }), { ids: [], micros: [], index: 5000000 })
})

test('parseBasket rejects bad input', () => {
  const bad = (q) => assert.ok(parseBasket(q).error, JSON.stringify(q))
  bad({})
  bad({ ids: 'netflix' })
  bad({ ids: 'netflix', micros: '2000000,3000000' })
  bad({ ids: 'netflix,netflix', micros: '2000000,2000000' })
  bad({ ids: 'not-a-company', micros: '2000000' })
  bad({ ids: 'constructor', micros: '2000000' })
  bad({ ids: 'Netflix', micros: '2000000' })
  bad({ ids: ['netflix'], micros: '2000000' })
  bad({ ids: 'netflix', micros: '1.5' })
  bad({ ids: 'netflix', micros: '1e6' })
  bad({ ids: 'netflix', micros: '-2000000' })
  bad({ ids: 'netflix', micros: '999999' })
  bad({ ids: 'netflix', micros: '100000001' })
  bad({ ids: 'netflix', micros: '02000000' })
  bad({ ids: 'netflix', micros: '2000000', index: '0' })
  bad({ ids: 'netflix,apple,nvidia,tesla,microsoft,amazon', micros: '1000000,1000000,1000000,1000000,1000000,1000000' })
  bad({ ids: 'netflix,apple', micros: '60000000,50000000' })
  bad({ ids: 'netflix', micros: '60000000', index: '50000000' })
})

const X = 'XsEH7wWfJJu2ZT3UCFeVfALnVA6CP5ur7Ee11KmzVpL'
const SPYX = 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W'
const SPYON = 'k18WJUULWheRkSpSquYGdNNmtuE2Vbw1hpuUi92ondo'
const KE = buyer({ headers: { 'x-vercel-ip-country': 'KE' }, query: {} })
const token = (id, mintAddr, issuer) => ({ id, symbol: id, name: id, platforms: { solana: mintAddr }, issuer_details: { name: issuer } })
const row = (address, price, reserve) => ({ attributes: { address, symbol: 'T', decimals: 8, price_usd: String(price), total_reserve_in_usd: String(reserve) } })

function routes({ netflixImpact, spyxImpact, offOut = '1240000', extra = {} }) {
  return [
    [RPC, rpc({
      [X]: mint(8, { multiplier: '1', newMultiplier: '10', newMultiplierEffectiveTimestamp: 1763337300 }),
      [SPYX]: mint(8, { multiplier: '1.0097654634480615', newMultiplier: '1.0097654634480615', newMultiplierEffectiveTimestamp: 1797562800 }),
      [SPYON]: mint(9, { multiplier: '1.011785049427111', newMultiplier: '1.011785049427111', newMultiplierEffectiveTimestamp: 1797555844 }),
    })],
    [/\/rwas\/netflix\?tokens=true/, () => ({ id: 'netflix', name: 'Netflix', symbol: 'nflx', asset_type: 'stock', tokenized_market_data: { current_price: 64.46, last_updated: '2026-12-23T10:00:00Z' }, tokens: [token('nflxx', X, 'xStocks')] })],
    [/\/rwas\/netflix\/market_chart/, () => ({ tokenized_prices: [] })],
    [new RegExp('/rwas/' + INDEX_ID + '\\?tokens=true'), () => ({
      id: INDEX_ID, name: 'SPDR S&P 500 ETF Trust', symbol: 'spy', asset_type: 'etf', image: { large: 'spy.png' },
      tokenized_market_data: { current_price: 730.08, last_updated: '2026-12-23T10:05:00Z' },
      tokens: [token('spyx', SPYX, 'xStocks'), token('spyon', SPYON, 'Ondo Finance')],
    })],
    [/onchain\/networks\/solana\/tokens\/multi\/(.+)$/, (m) => ({
      data: m[1].split(',').map((a) => ({ ...row(a, { [X]: 646.31, [SPYX]: 738.9, [SPYON]: 741.2 }[a], { [X]: 60000, [SPYX]: 2569742, [SPYON]: 300000 }[a]) })),
    })],
    [JUP, jupiter({
      [X + ':5000000']: { out: '771569', impact: netflixImpact },
      [X + ':4000000']: { out: offOut, impact: netflixImpact },
      [X + ':3000000']: { out: '462941', impact: netflixImpact },
      [SPYX]: { out: '678003', impact: spyxImpact },
      [SPYON]: { out: '6747575', impact: '0' },
      ['sell:' + X + ':771569']: { out: '4970000', impact: '0.0006' },
      ['sell:' + X + ':' + offOut]: { out: '3960000', impact: '0.0004' },
      ['sell:' + SPYX]: { out: '4990000', impact: '0.00006' },
      ...extra,
    })],
  ]
}

test('getBasket prices a leg per share from the live quote and the multiplier', async () => {
  stub = stubFetch(routes({ netflixImpact: '0.0006', spyxImpact: '0.00006' }))
  const { legs, index } = await getBasket({ ids: ['netflix', 'unilever'], micros: [5000000, 2000000], index: 5000000 }, KE.allows, true)
  const [nflx, uni] = legs
  assert.equal(nflx.buyable, true)
  assert.equal(nflx.mint, X)
  assert.equal(nflx.multiplier, 10)
  assert.ok(Math.abs(nflx.price - 5 / 0.0771569) < 1e-9, 'five dollars buys 0.0771569 shares')
  assert.equal(nflx.priceImpactPct, 0.06)
  assert.equal(nflx.reference, 64.46, 'the reference is CoinGecko per-share, not the 64.80 the Jupiter quote implies')
  assert.notEqual(nflx.reference, nflx.price)
  assert.equal(nflx.referenceSource, 'coingecko')
  assert.equal(nflx.referenceAt, '2026-12-23T10:00:00Z')
  assert.equal(uni.buyable, false)
  assert.match(uni.reason, /No Solana token/)
  assert.deepEqual([uni.reference, uni.referenceSource, uni.referenceAt], [null, null, null])
  assert.equal(uni.mint, null)
  assert.equal(index.id, INDEX_ID)
  assert.equal(index.buyable, true)
  assert.equal(index.image, 'spy.png')
  assert.deepEqual([index.reference, index.referenceSource, index.referenceAt], [730.08, 'coingecko', '2026-12-23T10:05:00Z'])
  assert.notEqual(index.reference, index.price)
  assert.ok(index.mint === SPYX || index.mint === SPYON)
  assert.ok(Math.abs(index.price - 730) < 10, 'S&P 500 token is priced per share, near the reference')
})

test('a thin pool is buyable on a clean quote, an off-reference quote is not', async () => {
  const r = routes({ netflixImpact: '0.0004', spyxImpact: '0.00006' })
  stub = stubFetch([
    [/onchain\/networks\/solana\/tokens\/multi\/(.+)$/, (m) => ({ data: m[1].split(',').map((a) => row(a, 646.31, 4000)) })],
    ...r,
  ])
  const thin = await getBasket({ ids: ['netflix'], micros: [5000000], index: null }, KE.allows, true)
  assert.equal(thin.legs[0].buyable, true, 'liquidity floor is not a buy rule, the quote is')
  stub.restore()
  stub = stubFetch(routes({ netflixImpact: '0.0004', spyxImpact: '0.00006' }))
  const off = await getBasket({ ids: ['netflix'], micros: [4000000], index: null }, KE.allows, true)
  assert.equal(off.legs[0].buyable, false)
  assert.match(off.legs[0].reason, /away from the reference price/)
})

test('a leg over 1% impact is shown but not buyable, never substituted', async () => {
  stub = stubFetch(routes({ netflixImpact: '0.02', spyxImpact: '0.00006' }))
  const { legs } = await getBasket({ ids: ['netflix'], micros: [3000000], index: null }, KE.allows, true)
  assert.equal(legs[0].buyable, false)
  assert.equal(legs[0].mint, X)
  assert.equal(legs[0].priceImpactPct, 2)
  assert.match(legs[0].reason, /over 1%/)
})

test('a leg with no reference price is not buyable, the stale-pool guard cannot run', async () => {
  const A = 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp'
  stub = stubFetch([
    [RPC, rpc({ [A]: mint(8) })],
    [/\/rwas\/apple\?tokens=true/, () => ({ id: 'apple', name: 'Apple', symbol: 'aapl', asset_type: 'stock', tokenized_market_data: {}, tokens: [token('aaplx', A, 'xStocks')] })],
    [/onchain\/networks\/solana\/tokens\/multi\//, () => ({ data: [row(A, 341.5, 900000)] })],
    [JUP, jupiter({ [A]: { out: '1464128', impact: '0.0001' } })],
  ])
  const { legs } = await getBasket({ ids: ['apple'], micros: [5000000], index: null }, KE.allows, true)
  assert.equal(legs[0].mint, A)
  assert.equal(legs[0].buyable, false)
  assert.match(legs[0].reason, /No reference price/)
  assert.ok(legs[0].price > 0, 'a Jupiter-derived price exists')
  assert.deepEqual([legs[0].reference, legs[0].referenceSource, legs[0].referenceAt], [null, null, null], 'and is not offered as the reference')
})

const sellCalls = (s) => s.calls.filter((c) => c.url.includes('outputMint=' + USDC)).map((c) => c.url.match(/inputMint=(\w+)/)[1])

test('the sell side is quoted once, for the picked issuer only, and the leg carries the round trip loss', async () => {
  stub = stubFetch(
    routes({
      netflixImpact: '0.0006',
      spyxImpact: '0.00006',
      extra: {
        [X + ':9000000']: { out: '1390000', impact: '0.0006' },
        ['sell:' + X + ':1390000']: { out: '8950000', impact: '0.0006' },
        [SPYX + ':9000000']: { out: '1220899', impact: '0.00006' },
        ['sell:' + SPYX + ':1220899']: { out: '8982000', impact: '0.00006' },
      },
    }),
  )
  const { legs, index } = await getBasket({ ids: ['netflix'], micros: [9000000], index: 9000000 }, KE.allows, true)
  assert.equal(legs[0].buyable, true)
  assert.ok(Math.abs(legs[0].roundTripPct - (50000 / 9000000) * 100) < 1e-9)
  assert.ok(Math.abs(index.roundTripPct - 0.2) < 1e-9)
  assert.deepEqual(sellCalls(stub).sort(), [SPYX, X].sort(), 'SPYON is not the pick, so it is never sold back')
})

test('a round trip loss over 2% is not buyable, exactly 2% is', async () => {
  stub = stubFetch(
    routes({
      netflixImpact: '0.0004',
      spyxImpact: '0.00006',
      extra: {
        [X + ':6000000']: { out: '925000', impact: '0.0004' },
        ['sell:' + X + ':925000']: { out: '5800000', impact: '0.0004' },
        [X + ':8000000']: { out: '1240000', impact: '0.0004' },
        ['sell:' + X + ':1240000']: { out: '7840000', impact: '0.0004' },
      },
    }),
  )
  const lossy = (await getBasket({ ids: ['netflix'], micros: [6000000], index: null }, KE.allows, true)).legs[0]
  assert.equal(lossy.buyable, false)
  assert.ok(Math.abs(lossy.roundTripPct - (200000 / 6000000) * 100) < 1e-9)
  assert.match(lossy.reason, /Selling back loses 3\.3%, over 2%/)
  assert.equal(lossy.mint, X, 'the leg still names what it would have bought')
  const edge = (await getBasket({ ids: ['netflix'], micros: [8000000], index: null }, KE.allows, true)).legs[0]
  assert.equal(edge.roundTripPct, 2)
  assert.equal(edge.buyable, true)
})

test('no sell quote means not buyable, with the reason', async () => {
  stub = stubFetch(routes({ netflixImpact: '0.0004', spyxImpact: '0.00006', extra: { [X + ':7000000']: { out: '1080000', impact: '0.0004' } } }))
  const leg = (await getBasket({ ids: ['netflix'], micros: [7000000], index: null }, KE.allows, true)).legs[0]
  assert.equal(leg.buyable, false)
  assert.equal(leg.roundTripPct, null)
  assert.match(leg.reason, /No sell quote/)
})

test('an unbuyable leg is not sold back, and every leg keeps the roundTripPct field', async () => {
  stub = stubFetch(routes({ netflixImpact: '0.02', spyxImpact: '0.00006' }))
  const leg = (await getBasket({ ids: ['netflix', 'unilever'], micros: [3000000, 2000000], index: null }, KE.allows, true)).legs
  assert.deepEqual(sellCalls(stub), [])
  for (const l of leg) assert.ok(Object.hasOwn(l, 'roundTripPct') && l.roundTripPct === null)
})

const reply = (country, query) => {
  const out = {}
  const res = { setHeader: (k, v) => (out[k] = v), status: (s) => ({ json: (b) => Object.assign(out, { status: s, body: b }) }) }
  return handler({ query, headers: country === undefined ? {} : { 'x-vercel-ip-country': country } }, res).then(() => out)
}

test('/api/basket answers 451 for US, GB, CA and AU before any quote, and never caches it', async () => {
  stub = stubFetch(routes({ netflixImpact: '0.0006', spyxImpact: '0.00006' }))
  const q = { ids: 'netflix', micros: '5000000' }
  for (const c of ['US', 'GB', 'CA', 'AU', 'us', ' gb ']) {
    const out = await reply(c, q)
    assert.equal(out.status, 451, c)
    assert.match(out['Cache-Control'], /s-maxage=0/)
  }
  assert.equal(stub.calls.length, 0, 'blocked requests reach no upstream')
})

test('/api/basket serves allowed countries, with a response no shared cache keeps', async () => {
  stub = stubFetch(routes({ netflixImpact: '0.0006', spyxImpact: '0.00006' }))
  for (const c of ['KE', 'DE', 'AE']) {
    const out = await reply(c, { ids: 'netflix', micros: '5000000' })
    assert.equal(out.status, 200, String(c))
    assert.equal(out.body.legs[0].id, 'netflix')
    assert.match(out['Cache-Control'], /s-maxage=0/, 'a cached 200 would be served to a blocked country')
  }
  assert.equal((await reply('KE', { ids: 'nope', micros: '5000000' })).status, 400)
})
