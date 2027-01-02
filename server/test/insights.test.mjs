import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { getInsights } from '../lib/insights.js'
import { RPC, mint, rpc, stubFetch } from './_stub.mjs'

let stub
afterEach(() => stub?.restore())

const SPLIT_MINT = 'XsEH7wWfJJu2ZT3UCFeVfALnVA6CP5ur7Ee11KmzVpL'
const LOST_MINT = 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W'
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const POOL = '7RQXW5KEBgHCcy1eSNs1Kh7BWaEL46q8jb9t18S151bL'
const E = 1798032000 // multiplier 1 until here, 10 from here
const iso = (s) => new Date(s * 1000).toISOString()
const trade = (kind, at, stockPrice) => ({
  attributes: {
    kind,
    block_timestamp: iso(at),
    volume_in_usd: '40',
    from_token_address: kind === 'buy' ? USDC : SPLIT_MINT,
    to_token_address: kind === 'buy' ? SPLIT_MINT : USDC,
    price_from_in_usd: kind === 'buy' ? '1.001' : String(stockPrice),
    price_to_in_usd: kind === 'buy' ? String(stockPrice) : '1.002',
  },
})
const routes = (accounts) => [
  [RPC, rpc(accounts)],
  [/pools\/\w+\/trades/, () => ({ data: [trade('buy', E + 100, 646.3), trade('sell', E + 50, 629.9), trade('buy', E - 100, 64.1)] })],
  [/pools\/\w+\/ohlcv\/hour/, () => ({ data: { attributes: { ohlcv_list: [[E + 3600, 640, 650, 630, 646, 12], [E - 3600, 63, 66, 62, 64, 3]] } } })],
]


const KOX = 'XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ'
const FREEZE = '91XxqBuCppj6vL9zTqjB651Fb6GoNgv2NU4o7aAueZ8c'
const MINTER = '7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj'
const withAuth = (info, extensions = []) => {
  const m = mint(8)
  Object.assign(m.data.parsed.info, info, { extensions })
  return m
}
const infoRoute = (attrs) => [/tokens\/\w+\/info/, () => ({ data: { attributes: { name: 'KOx', ...attrs } } })]
const facts = async (mintId, routesIn) => {
  stub = stubFetch(routesIn)
  return (await getInsights({ id: 'x', mint: mintId, pool: POOL, cur: '' })).token
}

test('token facts read freeze, pause and permanent delegate from the mint even when CoinGecko says null', async () => {
  const m = 'KoxPresent1'
  const t = await facts(m, [
    [RPC, rpc({ [m]: withAuth({ freezeAuthority: FREEZE, mintAuthority: MINTER }, [
      { extension: 'pausableConfig', state: { authority: MINTER, paused: false } },
      { extension: 'permanentDelegate', state: { delegate: MINTER } },
    ]) })],
    infoRoute({ freeze_authority: null, mint_authority: null }),
  ])
  assert.equal(t.ok, true)
  assert.deepEqual([t.data.freezeAuthority, t.data.mintAuthority], [FREEZE, MINTER])
  assert.match(t.data.note, /can freeze your balance, pause all transfers and move tokens out of any wallet/)
  assert.doesNotMatch(t.data.note, /cannot/)
})

test('token facts: authorities truly absent on chain say the issuer cannot freeze or move', async () => {
  const m = 'KoxAbsent1'
  const t = await facts(m, [[RPC, rpc({ [m]: withAuth({ freezeAuthority: null, mintAuthority: null }) })], infoRoute({})])
  assert.deepEqual([t.data.freezeAuthority, t.data.mintAuthority], [null, null])
  assert.match(t.data.note, /cannot freeze or move/)
})

test('token facts: a failed chain read hides the card and leaves other sections ok', async () => {
  stub = stubFetch([
    [RPC, () => ({ status: 429, body: {} })],
    infoRoute({ freeze_authority: null, mint_authority: null }),
    [/holders_chart/, () => ({ data: { attributes: { token_holders_list: [['2026-12-01T00:00:00Z', 10], ['2026-12-08T00:00:00Z', 12]] } } })],
  ])
  const ins = await getInsights({ id: 'x', mint: 'KoxDown1', pool: POOL, cur: '' })
  assert.equal(ins.token.ok, false)
  assert.equal(ins.holders.ok, true)
})

test('token facts: a pause authority that was revoked is not a power', async () => {
  const m = 'KoxRevoked1'
  const t = await facts(m, [
    [RPC, rpc({ [m]: withAuth({ freezeAuthority: FREEZE, mintAuthority: null }, [{ extension: 'pausableConfig', state: { authority: null, paused: false } }]) })],
    infoRoute({}),
  ])
  assert.match(t.data.note, /can freeze your balance\./)
})

test('tape and candles are per share, with the multiplier in force at each timestamp', async () => {
  stub = stubFetch(routes({ [SPLIT_MINT]: mint(8, { multiplier: '1', newMultiplier: '10', newMultiplierEffectiveTimestamp: E }) }))
  const ins = await getInsights({ id: 'netflix', mint: SPLIT_MINT, pool: POOL, cur: '' })
  assert.equal(ins.tape.ok, true)
  const prices = ins.tape.data.last.map((t) => [t.kind, t.price])
  assert.deepEqual(prices.map(([k]) => k), ['buy', 'sell', 'buy'])
  assert.ok(Math.abs(prices[0][1] - 64.63) < 1e-9, 'buy: stock side is price_to, raw 646.3 over 10')
  assert.ok(Math.abs(prices[1][1] - 62.99) < 1e-9, 'sell: stock side is price_from, not the USDC leg')
  assert.ok(Math.abs(prices[2][1] - 64.1) < 1e-9, 'before the split the multiplier was 1')
  assert.equal(ins.candles.ok, true)
  assert.deepEqual(ins.candles.data[0], [(E - 3600) * 1000, 63, 66, 62, 64, 3])
  const [t, o, h, l, c, v] = ins.candles.data[1]
  assert.equal(t, (E + 3600) * 1000)
  assert.deepEqual([o, h, l, c, v], [64, 65, 63, 64.6, 12])
})

test('without a readable multiplier tape and candles fail instead of showing raw prices', async () => {
  stub = stubFetch([[RPC, () => ({ status: 429, body: {} })], ...routes({}).slice(1)])
  const ins = await getInsights({ id: 'netflix', mint: LOST_MINT, pool: POOL, cur: '' })
  assert.equal(ins.tape.ok, false)
  assert.equal(ins.candles.ok, false)
  assert.match(ins.candles.error, /multiplier/)
  assert.match(ins.tape.error, /multiplier/)
})

test('exchange prices are only those of the token with this mint, never another issuer token of the company', async () => {
  const venue = (coin, base, price) => ({
    coin_id: coin, base, target: 'USDT', market: { name: coin, identifier: coin }, converted_last: { usd: price },
    bid_ask_spread_percentage: 0.1, cost_to_move_up_usd: 9000, cost_to_move_down_usd: 9000, converted_volume: { usd: 20000 },
  })
  stub = stubFetch([
    [/\/rwas\/ko\/tickers/, () => ({ tickers: [venue('ko-ondo', 'KOON', 10), venue('ko-xstock', 'KOX', 94)] })],
    [/\/rwas\/ko\?/, () => ({ tokens: [{ id: 'ko-ondo', platforms: { solana: 'KoonMint' } }, { id: 'ko-xstock', platforms: { solana: 'KoxMint' } }] })],
    [/\/rwas\/solo\/tickers/, () => ({ tickers: [venue('ko-ondo', 'KOON', 10)] })],
    [/\/rwas\/solo\?/, () => ({ tokens: [{ id: 'ko-xstock', platforms: { solana: 'KoxMint' } }] })],
  ])
  const ins = await getInsights({ id: 'ko', mint: 'KoxMint', pool: POOL, cur: '' })
  assert.deepEqual([ins.exchanges.data.best.pair, ins.exchanges.data.best.price, ins.exchanges.data.venues], ['KOX/USDT', 94, 1])
  assert.equal((await getInsights({ id: 'ko', mint: 'KoonMint', pool: POOL, cur: '' })).exchanges.data.best.pair, 'KOON/USDT')
  // No exchange lists this very token: no comparison at all.
  assert.equal((await getInsights({ id: 'solo', mint: 'KoxMint', pool: POOL, cur: '' })).exchanges.ok, false)
})
