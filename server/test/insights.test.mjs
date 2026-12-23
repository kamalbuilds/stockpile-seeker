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
