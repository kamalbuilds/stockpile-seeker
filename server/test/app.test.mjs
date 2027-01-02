import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { appConfig, asksV1, JUPITER_HOSTS, olderThan, outdated, SELLER_NOTE, UPDATE, V1_ENDS } from '../lib/app.js'
import { INDEX_ID } from '../lib/basket.js'
import asset from '../api/asset.js'
import basket from '../api/basket.js'
import lists from '../api/lists.js'
import { BUILD, builds, JUP, jupiter, jupiterPrice, PRICES, RPC, mint, rpc, stubFetch } from './_stub.mjs'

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
  assert.deepEqual(appConfig(0, { JUPITER_HOST: 'api.jup.ag', JUPITER_API_VERSION: '3' }).jupiter, { host: 'api.jup.ag', version: 3 })
  for (const JUPITER_HOST of ['lite-api.jup.ag', 'evil.example', 'api.jup.ag.evil.example', 'https://api.jup.ag', ' api.jup.ag', ''])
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
  for (const low of ['soon', '0.4.0', '0.0.0', '0.4.99']) assert.equal(appConfig(V1_ENDS, { MIN_APP_VERSION: low }).minVersion, '0.5.0', low)
  assert.equal(appConfig(V1_ENDS, { MIN_APP_VERSION: '0.5.1' }).minVersion, '0.5.1')
  assert.equal(appConfig(V1_ENDS - 1, { MIN_APP_VERSION: '0.4.0' }).minVersion, '0.4.0')
  assert.deepEqual(['0.4.9', '0.5.0', '0.10.0'].map((v) => olderThan(v, '0.5.0')), [true, false, false])
  assert.deepEqual([asksV1(asked()), asksV1(asked('0.4.0')), asksV1(asked('0.5.0'))], [true, true, false])
})

test('/api/app answers the host, the version and the oldest app that can trade', async () => {
  const out = await call(lists, { list: 'app' })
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

// Out amounts for a share at 334.3 dollars: 5 dollars buys 0.01496 of it.
const FAIR = { out: '1496000' }
const BACK = { out: '4990000' }
let n = 0
// Every case measures a token of its own, because a measurement is kept for five minutes.
const fresh = (k) => `${k}${'1'.repeat(40)}`.slice(0, 41) + String(++n).padStart(2, '0')
async function offered(quotes, { deep = 463896, country = 'KE', ondo = 624, micros = '5000000', down = false } = {}) {
  const [x, o] = [fresh('Xs'), fresh('ondo')]
  const at = (v) => Object.fromEntries(Object.entries(v).map(([k, q]) => [k.replace('X', x).replace('O', o), q]))
  stub = stubFetch([
    [BUILD, builds(at(quotes))],
    [RPC, rpc({ [x]: mint(8, flat), [o]: mint(8, flat) })],
    [/simple\/price\?ids=solana/, () => ({ solana: { usd: 57.4, last_updated_at: 1798877000 } })],
    [/\/rwas\/[\w-]+\?tokens=true/, () => ({ id: 'apple', name: 'Apple', symbol: 'aapl', asset_type: 'etf', tokenized_market_data: { current_price: 334.3, last_updated: '2027-01-02T08:00:00Z' }, tokens: [token(o, 'Ondo Finance'), token(x, 'xStocks')] })],
    [/onchain\/networks\/solana\/tokens\/multi\//, () => (down ? { status: 500, body: {} } : { data: [row(o, 334, ondo), row(x, 334.31, deep)] })],
    [PRICES, jupiterPrice()],
  ])
  const t = realNow() + ++n * 120_000
  at2(t)
  const out = await call(basket, { ids: 'apple', micros, app: '0.5.0' }, country)
  const calls = stub.calls.filter((c) => c.url.includes('jup.ag'))
  stub.restore()
  Date.now = realNow
  return { calls, leg: out.body.legs[0], o, out, x }
}
const at2 = (ms) => (Date.now = () => ms)

test('0.5.0 basket: the service measures route, impact and way back itself and sends them along', async () => {
  const { calls, leg, out, x } = await offered({ X: FAIR, 'sell:X': BACK })
  assert.deepEqual([leg.issuer, leg.mint, leg.buyable, leg.reason], ['xStocks', x, true, null])
  assert.ok(Math.abs(leg.roundTripPct - 0.2) < 1e-9 && Math.abs(leg.priceImpactPct - 0.01) < 1e-9 && Math.abs(leg.price - 334.22) < 0.1)
  assert.deepEqual(out.body.solReference, { price: 57.4, source: 'coingecko', at: '2027-01-02T08:03:20.000Z' })
  assert.equal(calls.length, 2)
  assert.ok(calls.every((c) => c.url.includes('/swap/v2/build') && c.init.redirect === 'error'))
})

test('0.5.0 basket: each limit refuses on its own with its reason, and exactly the limit passes', async () => {
  for (const [what, quotes, why] of [
    ['no route', {}, /No Jupiter route/],
    ['impact', { X: { ...FAIR, impact: '0.0101' }, 'sell:X': BACK }, /Price impact 1\.01% is over 1%/],
    ['price', { X: { out: '1600000' }, 'sell:X': BACK }, /away from the reference price/],
    ['way back', { X: FAIR, 'sell:X': { out: '4899000' } }, /Selling back loses 2\.0%, over 2%/],
    ['no way back', { X: FAIR }, /No sell quote/],
  ]) {
    const { leg } = await offered(quotes)
    assert.equal(leg.buyable, false, what)
    assert.match(leg.reason, why, what)
  }
  assert.equal((await offered({ X: { ...FAIR, impact: '0.01' }, 'sell:X': { out: '4900000' } })).leg.buyable, true)
})

test('0.5.0 basket: a company whose first token has no route is offered through its next one', async () => {
  const { leg, o } = await offered({ O: FAIR, 'sell:O': BACK })
  assert.deepEqual([leg.issuer, leg.mint, leg.buyable], ['Ondo Finance', o, true])
  const barred = await offered({ O: FAIR, 'sell:O': BACK }, { country: 'DE' })
  assert.equal(barred.leg.buyable, false, 'the next one is not offered where its issuer is barred')
  const both = await offered({ X: FAIR, 'sell:X': BACK }, { ondo: 90000 })
  assert.deepEqual(both.leg.others.map((x) => [x.issuer, x.mint, x.decimals, x.multiplier]), [['Ondo Finance', both.o, 8, 1]], 'a deep second token goes along')
  assert.equal((await offered({ X: FAIR, 'sell:X': BACK })).leg.others, undefined, 'a shallow one does not')
})

test('0.5.0 basket: Jupiter busy or down is not "no route": a deep pool near the reference stays, a small or unread one goes', async () => {
  for (const status of [429, 500]) {
    const deep = await offered({ X: status })
    assert.deepEqual([deep.leg.buyable, deep.leg.roundTripPct, deep.leg.priceImpactPct], [true, null, null], 'the app measures what the service could not')
    for (const o of [{ deep: 24_999 }, { down: true }]) {
      const { leg } = await offered({ X: status, O: status }, o)
      assert.equal(leg.buyable, false)
      assert.match(leg.reason, /could not be asked/)
    }
  }
  const read = await offered({ X: FAIR, 'sell:X': BACK }, { down: true })
  assert.equal(read.leg.buyable, true, 'pools that CoinGecko could not read do not matter once Jupiter was measured')
})

test('measuring: one look serves every amount up to its size, nobody asks twice in five minutes, and a closed door is not knocked on', async () => {
  const { measure } = await import('../lib/depth.js')
  const mint1 = fresh('Xs')
  let t = realNow() + 9e8
  at2(t)
  let busy = false
  stub = stubFetch([[BUILD, (m) => (busy ? { status: 429, body: {} } : builds({ [mint1]: FAIR, ['sell:' + mint1]: BACK })(m))]])
  const asked = () => stub.calls.length
  await Promise.all([measure(mint1, 1_000_000), measure(mint1, 5_000_000), measure(mint1, 3_000_000)])
  assert.equal(asked(), 2)
  await measure(mint1, 5_000_001)
  assert.equal(asked(), 4, 'a larger amount is measured at a larger size')
  at2((t += 299_000))
  await measure(mint1, 5_000_000)
  assert.equal(asked(), 4)
  at2((t += 2_000))
  busy = true
  assert.equal(await measure(mint1, 5_000_000), null)
  const refused = asked()
  assert.equal(await measure(mint1, 25_000_000), null)
  assert.equal(asked(), refused, 'refused once, the next look waits')
  busy = false
  at2((t += 2_000))
  assert.equal((await measure(mint1, 5_000_000)).routable, true)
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
  // v0.4.0 titles its sale screen "Sell " and this name, and its stock page with the name alone.
  assert.equal(page.body.name, 'Apple (update Stockpile to trade)')
  assert.equal((await call(asset, { id: 'microsoft', app: '0.5.0' })).body.name, 'Apple')
  at(V1_ENDS - 1)
  assert.equal((await call(asset, { id: 'microsoft' })).body.name, 'Apple')
  assert.match(SELLER_NOTE, /^ \(update Stockpile/)
  assert.ok(UPDATE.length < 220 && !UPDATE.includes('://'))
})

test('a version that can still sell is never told otherwise by its name, also when a later minimum leaves it behind', async () => {
  process.env.MIN_APP_VERSION = '0.6.0'
  try {
    stub = stubFetch(market('microsoft'))
    const page = (await call(asset, { id: 'microsoft', app: '0.5.0' })).body
    assert.deepEqual([page.name, page.best], ['Apple', null])
  } finally {
    delete process.env.MIN_APP_VERSION
  }
})

test('the deepest token is passed over where its issuer may not be bought, for new and old versions', async () => {
  const BACKPACK = 'AAPLEBackpackMint1111111111111111111111111'
  const deep = (id) => [
    [RPC, rpc({ [A]: mint(8, flat), [ONDO]: mint(9, flat), [BACKPACK]: mint(8, flat) })],
    [new RegExp('/rwas/' + id + '\\?tokens=true'), () => ({ id, name: 'Apple', symbol: 'aapl', asset_type: 'etf', tokenized_market_data: { current_price: 334.3, last_updated: '2027-01-02T08:00:00Z' }, tokens: [token(BACKPACK, 'Backpack'), token(ONDO, 'Ondo Finance'), token(A, 'xStocks')] })],
    [/onchain\/networks\/solana\/tokens\/multi\//, () => ({ data: [row(BACKPACK, 334.3, 9e6), row(ONDO, 334.3, 8e5), row(A, 334.31, 4e5)] })],
    [PRICES, jupiterPrice()],
    [BUILD, builds({ [A]: { out: '1490000' }, [ONDO]: { out: '14990000' }, [BACKPACK]: { out: '1499000' }, ['sell:' + A]: BACK, ['sell:' + ONDO]: BACK, ['sell:' + BACKPACK]: BACK })],
    [JUP, jupiter({ [A]: { out: '1490000', impact: '0.0001' }, [ONDO]: { out: '14990000', impact: '0.0001' }, [BACKPACK]: { out: '1499000', impact: '0.0001' }, ['sell:' + A]: { out: '4990000', impact: '0' }, ['sell:' + ONDO]: { out: '4990000', impact: '0' } })],
  ]
  stub = stubFetch(deep('amazon'))
  const pick = async (country, version) => (await call(basket, { ids: 'amazon', micros: '5000000', ...version }, country)).body.legs[0].issuer
  for (const version of [{ app: '0.5.0' }, {}]) {
    assert.equal(await pick('KE', version), 'Ondo Finance', 'the deepest allowed one')
    assert.equal(await pick('DE', version), 'xStocks', 'Ondo is not offered in Germany, and Backpack nowhere')
  }
})

test('an old version: Jupiter being busy answers "try again" for the whole basket, never "no route", and is asked again', async () => {
  let busy = true
  const honest = jupiter({ [A]: { out: '897000', impact: '0.0001' }, ['sell:' + A]: { out: '2994000', impact: '0' } })
  stub = stubFetch([[JUP, (m) => (busy ? { status: 429, body: {} } : honest(m))], ...market('nvidia')])
  const ask = () => call(basket, { ids: 'nvidia', micros: '3000000' }, 'DE')
  const out = await ask()
  assert.deepEqual([out.status, out.body], [503, { error: 'Jupiter is busy right now. Try again in a minute.' }])
  busy = false
  assert.equal((await ask()).body.legs[0].buyable, true)
})

test('functions: at most ten here, so that the two of the sharing pull request still fit in the twelve of the free plan, and the old addresses lead to the one file', async () => {
  const { readdirSync, readFileSync } = await import('node:fs')
  const here = new URL('..', import.meta.url)
  const files = readdirSync(new URL('api', here))
  assert.ok(files.length <= 10, files.join())
  const { rewrites } = JSON.parse(readFileSync(new URL('vercel.json', here), 'utf8'))
  const names = /^\/api\/:list\(([a-z|]+)\)$/.exec(rewrites[0].source)[1].split('|')
  assert.deepEqual(rewrites, [{ source: `/api/:list(${names.join('|')})`, destination: '/api/lists?list=:list' }])
  assert.deepEqual(names, ['app', 'catalog', 'mints', 'search'], 'installed apps call these')
  assert.ok(names.every((name) => !files.includes(name + '.js')), 'a file of the same name would win over the rewrite')
  stub = stubFetch([[/\/rwas\//, () => ({ tokens: [{ platforms: { solana: A } }] })]])
  const keys = { app: 'jupiter', catalog: 'companies', mints: 'mints', search: 'results' }
  for (const list of names) assert.ok(keys[list] in (await call(lists, { list, q: 'appl' })).body, list)
  for (const list of ['constructor', 'nope', undefined]) assert.equal((await call(lists, { list })).status, 404, String(list))
})
