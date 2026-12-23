import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { INDEX_ID, getBasket, parseBasket } from '../lib/basket.js'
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
const token = (id, mintAddr, issuer) => ({ id, symbol: id, name: id, platforms: { solana: mintAddr }, issuer_details: { name: issuer } })
const row = (address, price, reserve) => ({ attributes: { address, symbol: 'T', decimals: 8, price_usd: String(price), total_reserve_in_usd: String(reserve) } })

function routes({ netflixImpact, spyxImpact, offOut = '1240000' }) {
  return [
    [RPC, rpc({
      [X]: mint(8, { multiplier: '1', newMultiplier: '10', newMultiplierEffectiveTimestamp: 1763337300 }),
      [SPYX]: mint(8, { multiplier: '1.0097654634480615', newMultiplier: '1.0097654634480615', newMultiplierEffectiveTimestamp: 1797562800 }),
      [SPYON]: mint(9, { multiplier: '1.011785049427111', newMultiplier: '1.011785049427111', newMultiplierEffectiveTimestamp: 1797555844 }),
    })],
    [/\/rwas\/netflix\?tokens=true/, () => ({ id: 'netflix', name: 'Netflix', symbol: 'nflx', asset_type: 'stock', tokenized_market_data: { current_price: 64.46 }, tokens: [token('nflxx', X, 'xStocks')] })],
    [/\/rwas\/netflix\/market_chart/, () => ({ tokenized_prices: [] })],
    [new RegExp('/rwas/' + INDEX_ID + '\\?tokens=true'), () => ({
      id: INDEX_ID, name: 'SPDR S&P 500 ETF Trust', symbol: 'spy', asset_type: 'etf', image: { large: 'spy.png' },
      tokenized_market_data: { current_price: 730.08 },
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
    })],
  ]
}

test('getBasket prices a leg per share from the live quote and the multiplier', async () => {
  stub = stubFetch(routes({ netflixImpact: '0.0006', spyxImpact: '0.00006' }))
  const { legs, index } = await getBasket({ ids: ['netflix', 'unilever'], micros: [5000000, 2000000], index: 5000000 })
  const [nflx, uni] = legs
  assert.equal(nflx.buyable, true)
  assert.equal(nflx.mint, X)
  assert.equal(nflx.multiplier, 10)
  assert.ok(Math.abs(nflx.price - 5 / 0.0771569) < 1e-9, 'five dollars buys 0.0771569 shares')
  assert.equal(nflx.priceImpactPct, 0.06)
  assert.equal(uni.buyable, false)
  assert.match(uni.reason, /No Solana token/)
  assert.equal(uni.mint, null)
  assert.equal(index.id, INDEX_ID)
  assert.equal(index.buyable, true)
  assert.equal(index.image, 'spy.png')
  assert.ok(index.mint === SPYX || index.mint === SPYON)
  assert.ok(Math.abs(index.price - 730) < 10, 'S&P 500 token is priced per share, near the reference')
})

test('a thin pool is buyable on a clean quote, an off-reference quote is not', async () => {
  const r = routes({ netflixImpact: '0.0004', spyxImpact: '0.00006' })
  stub = stubFetch([
    [/onchain\/networks\/solana\/tokens\/multi\/(.+)$/, (m) => ({ data: m[1].split(',').map((a) => row(a, 646.31, 4000)) })],
    ...r,
  ])
  const thin = await getBasket({ ids: ['netflix'], micros: [5000000], index: null })
  assert.equal(thin.legs[0].buyable, true, 'liquidity floor is not a buy rule, the quote is')
  stub.restore()
  stub = stubFetch(routes({ netflixImpact: '0.0004', spyxImpact: '0.00006' }))
  const off = await getBasket({ ids: ['netflix'], micros: [4000000], index: null })
  assert.equal(off.legs[0].buyable, false)
  assert.match(off.legs[0].reason, /away from the reference price/)
})

test('a leg over 1% impact is shown but not buyable, never substituted', async () => {
  stub = stubFetch(routes({ netflixImpact: '0.02', spyxImpact: '0.00006' }))
  const { legs } = await getBasket({ ids: ['netflix'], micros: [3000000], index: null })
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
  const { legs } = await getBasket({ ids: ['apple'], micros: [5000000], index: null })
  assert.equal(legs[0].mint, A)
  assert.equal(legs[0].buyable, false)
  assert.match(legs[0].reason, /No reference price/)
})
