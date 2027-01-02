import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { appConfig, asksV1, JUPITER_HOSTS, olderThan, outdated, UPDATE, V1_ENDS } from '../lib/app.js'
import { INDEX_ID } from '../lib/basket.js'
import app from '../api/app.js'
import asset from '../api/asset.js'
import basket from '../api/basket.js'
import { JUP, jupiter, jupiterPrice, PRICES, RPC, mint, rpc, stubFetch } from './_stub.mjs'

let stub
const realNow = Date.now
afterEach(() => {
  stub?.restore()
  Date.now = realNow
})
const at = (ms) => (Date.now = () => ms)
const call = async (route, query, country = 'KE') => {
  const out = { headers: {} }
  const res = { setHeader: (k, v) => (out.headers[k] = v), status: (s) => ((out.status = s), res), json: (b) => ((out.body = b), res) }
  await route({ query, headers: { 'x-vercel-ip-country': country } }, res)
  return out
}

test('the app is sent to api.jup.ag version 2 by default, and only to a listed host and a whole version from 2 to 9', () => {
  assert.deepEqual(appConfig(0, {}), { jupiter: { host: 'api.jup.ag', version: 2 }, minVersion: '0.0.0' })
  assert.deepEqual(appConfig(0, { JUPITER_HOST: 'lite-api.jup.ag', JUPITER_API_VERSION: '3' }).jupiter, { host: 'lite-api.jup.ag', version: 3 })
  for (const JUPITER_HOST of ['evil.example', 'api.jup.ag.evil.example', 'https://api.jup.ag', ' api.jup.ag', ''])
    assert.equal(appConfig(0, { JUPITER_HOST }).jupiter.host, 'api.jup.ag', JUPITER_HOST)
  for (const JUPITER_API_VERSION of ['1', '0', '10', '2.5', 'x', '-2', ''])
    assert.equal(appConfig(0, { JUPITER_API_VERSION }).jupiter.version, 2, JUPITER_API_VERSION)
  assert.ok(JUPITER_HOSTS.every((h) => /^[a-z-]+\.jup\.ag$/.test(h)))
})

test('versions before 0.5.0 are told to update from 1 March 2027, to the millisecond, and 0.5.0 is not', () => {
  assert.equal(new Date(V1_ENDS).toISOString(), '2027-03-01T00:00:00.000Z')
  const asked = (version) => ({ query: version === undefined ? {} : { app: version } })
  at(V1_ENDS - 1)
  for (const v of [undefined, '0.4.0', '0.5.0']) assert.equal(outdated(asked(v)), false, String(v))
  at(V1_ENDS)
  for (const v of [undefined, '', '0.4.0', '0.4.99', 'nonsense', ['0.5.0', '0.4.0']]) assert.equal(outdated(asked(v)), true, String(v))
  for (const v of ['0.5.0', '0.5.1', '0.10.0', '1.0.0']) assert.equal(outdated(asked(v)), false, v)
  assert.equal(appConfig(0, { MIN_APP_VERSION: '0.6.0' }).minVersion, '0.6.0')
  assert.equal(appConfig(V1_ENDS, { MIN_APP_VERSION: 'soon' }).minVersion, '0.5.0')
  assert.deepEqual(['0.4.9', '0.5.0', '0.10.0'].map((v) => olderThan(v, '0.5.0')), [true, false, false])
  assert.deepEqual([asksV1(asked()), asksV1(asked('0.4.0')), asksV1(asked('0.5.0'))], [true, true, false])
})

test('/api/app answers the host, the version and the oldest app that can trade', async () => {
  const out = await call(app, {})
  assert.deepEqual([out.status, out.body], [200, { jupiter: { host: 'api.jup.ag', version: 2 }, minVersion: '0.0.0' }])
})

const A = 'XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp'
const ONDO = '123mYEnRLM2LLYsJW3K6oyYh8uP1fngj732iG638ondo'
const token = (m, issuer) => ({ id: m, symbol: 'aaplx', name: 'Apple', platforms: { solana: m }, issuer_details: { name: issuer } })
const row = (address, price, reserve) => ({ attributes: { address, symbol: 'AAPL', decimals: 8, price_usd: String(price), total_reserve_in_usd: String(reserve) } })
const flat = { multiplier: '1', newMultiplier: '1', newMultiplierEffectiveTimestamp: 0 }
const market = (id, price = 334.3) => [
  [RPC, rpc({ [A]: mint(8, flat), [ONDO]: mint(9, flat) })],
  [/simple\/price\?ids=solana/, () => ({ solana: { usd: 57.4, last_updated_at: 1798877000 } })],
  [new RegExp('/rwas/' + id + '\\?tokens=true'), () => ({ id, name: 'Apple', symbol: 'aapl', asset_type: 'etf', tokenized_market_data: { current_price: price, last_updated: '2027-01-02T08:00:00Z' }, tokens: [token(ONDO, 'Ondo Finance'), token(A, 'xStocks')] })],
  [/onchain\/networks\/solana\/tokens\/multi\//, () => ({ data: [row(ONDO, 299.4, 624), row(A, 334.31, 463896)] })],
  [PRICES, jupiterPrice()],
]

test('a 0.5.0 basket names the deepest allowed token of each company and asks Jupiter for no quote at all', async () => {
  stub = stubFetch([...market('apple'), ...market(INDEX_ID)])
  const out = await call(basket, { ids: 'apple', micros: '5000000', index: '1000000', app: '0.5.0' })
  assert.equal(out.status, 200)
  for (const leg of [out.body.legs[0], out.body.index])
    assert.deepEqual([leg.issuer, leg.mint, leg.decimals, leg.multiplier, leg.price, leg.reference, leg.buyable, leg.priceImpactPct, leg.roundTripPct, leg.reason], ['xStocks', A, 8, 1, 334.31, 334.3, true, null, null, null])
  assert.deepEqual(out.body.solReference, { price: 57.4, source: 'coingecko', at: '2027-01-02T08:03:20.000Z' })
  const jup = stub.calls.filter((c) => c.url.includes('jup.ag'))
  assert.ok(jup.length >= 1 && jup.every((c) => c.url.includes('/price/v3')), 'only the shared price call: ' + jup.map((c) => c.url))
})

test('a 0.5.0 leg without a reference price is not offered, and the country gate still picks the issuers', async () => {
  stub = stubFetch(market('tesla', null))
  const none = await call(basket, { ids: 'tesla', micros: '5000000', app: '0.5.0' })
  assert.deepEqual([none.body.legs[0].buyable, none.body.legs[0].reason], [false, 'No reference price to check this purchase against'])
  for (const c of ['US', 'IN']) assert.equal((await call(basket, { ids: 'tesla', micros: '5000000', app: '0.5.0' }, c)).status, 451, c)
})

test('from 1 March an old version is told to update in words it shows as they are, after the country gate, and keeps its prices', async () => {
  at(V1_ENDS + 1000)
  stub = stubFetch(market('microsoft'))
  const q = { ids: 'microsoft', micros: '5000000' }
  const old = await call(basket, q)
  assert.deepEqual([old.status, old.body], [426, { error: UPDATE }])
  assert.equal(stub.calls.length, 0, 'nothing is asked for a version that cannot trade')
  assert.equal((await call(basket, q, 'US')).status, 451, 'the country answer comes first')
  assert.equal((await call(basket, { ...q, app: '0.5.0' })).status, 200)
  const page = await call(asset, { id: 'microsoft' })
  assert.equal(page.status, 200)
  assert.equal(page.body.best, null)
  assert.ok(page.body.issuers.some((i) => i.price > 0), 'prices stay')
  assert.equal((await call(asset, { id: 'microsoft', app: '0.5.0' })).body.best, A)
})

test('the deepest token is passed over where its issuer may not be bought, for new and old versions', async () => {
  const BACKPACK = 'AAPLEBackpackMint1111111111111111111111111'
  const deep = (id) => [
    [RPC, rpc({ [A]: mint(8, flat), [ONDO]: mint(9, flat), [BACKPACK]: mint(8, flat) })],
    [new RegExp('/rwas/' + id + '\\?tokens=true'), () => ({ id, name: 'Apple', symbol: 'aapl', asset_type: 'etf', tokenized_market_data: { current_price: 334.3, last_updated: '2027-01-02T08:00:00Z' }, tokens: [token(BACKPACK, 'Backpack'), token(ONDO, 'Ondo Finance'), token(A, 'xStocks')] })],
    [/onchain\/networks\/solana\/tokens\/multi\//, () => ({ data: [row(BACKPACK, 334.3, 9e6), row(ONDO, 334.3, 8e5), row(A, 334.31, 4e5)] })],
    [PRICES, jupiterPrice()],
    [JUP, jupiter({ [A]: { out: '1490000', impact: '0.0001' }, [ONDO]: { out: '14990000', impact: '0.0001' }, [BACKPACK]: { out: '1499000', impact: '0.0001' }, ['sell:' + A]: { out: '4990000', impact: '0' }, ['sell:' + ONDO]: { out: '4990000', impact: '0' } })],
  ]
  stub = stubFetch(deep('amazon'))
  const pick = async (country, version) => (await call(basket, { ids: 'amazon', micros: '5000000', ...version }, country)).body.legs[0].issuer
  for (const version of [{ app: '0.5.0' }, {}]) {
    assert.equal(await pick('KE', version), 'Ondo Finance', 'the deepest allowed one')
    assert.equal(await pick('DE', version), 'xStocks', 'Ondo is not offered in Germany, and Backpack nowhere')
  }
})

test('an old version: Jupiter being busy is asked again, not remembered as no route', async () => {
  let busy = true
  const honest = jupiter({ [A]: { out: '897000', impact: '0.0001' }, ['sell:' + A]: { out: '2994000', impact: '0' } })
  stub = stubFetch([[JUP, (m) => (busy ? { status: 429, body: {} } : honest(m))], ...market('nvidia')])
  const ask = async () => (await call(basket, { ids: 'nvidia', micros: '3000000' }, 'DE')).body.legs[0]
  assert.equal((await ask()).buyable, false)
  busy = false
  assert.equal((await ask()).buyable, true)
})
