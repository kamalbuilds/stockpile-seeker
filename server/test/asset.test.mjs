import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { getAsset } from '../lib/asset.js'
import { JUP, RPC, jupiter, mint, rpc, stubFetch } from './_stub.mjs'

let stub
afterEach(() => stub?.restore())

const XSTOCK = 'XsEH7wWfJJu2ZT3UCFeVfALnVA6CP5ur7Ee11KmzVpL'
const ONDO = 'g4KnPrxPLeeKkwvDmZFMtYQPM64eHeShbD55vK6ondo'
const SPLIT = { multiplier: '1', newMultiplier: '10', newMultiplierEffectiveTimestamp: 1763337300 }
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
  [JUP, jupiter({ [x]: { out: '771569', impact: '0.0006' } })],
]

test('issuer prices are per share and a stale unroutable pool carries no premium', async () => {
  stub = stubFetch(routes('netflix', XSTOCK, ONDO, { [XSTOCK]: mint(8, SPLIT), [ONDO]: mint(9, SPLIT) }))
  const a = await getAsset('netflix')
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

test('an unreadable multiplier gives null price and premium, not the raw price', async () => {
  stub = stubFetch([[RPC, () => ({ status: 503, body: {} })], ...routes('apple', 'DownMintX', 'DownMintO', {}).slice(1)])
  const a = await getAsset('apple')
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
  const a = await getAsset('netflix')
  assert.equal(a.reference.price, 64.46)
  assert.equal(a.reference.source, 'coingecko')
  assert.equal(a.reference.updatedAt, '2026-12-23T10:00:00Z')
  assert.notEqual(a.reference.price, a.issuers.find((i) => i.mint === XSTOCK).price)
})

test('a missing, zero or negative CoinGecko price is no reference, never a pool or Jupiter price', async () => {
  for (const [id, price] of [['nvidia', null], ['tesla', 0], ['microsoft', -5], ['amazon', 'abc']]) {
    stub = stubFetch(routes(id, 'X' + id, 'O' + id, { ['X' + id]: mint(8, SPLIT), ['O' + id]: mint(9, SPLIT) }, price))
    const a = await getAsset(id)
    assert.equal(a.reference.price, null, id)
    assert.equal(a.reference.source, null, id)
    assert.ok(a.issuers.some((i) => i.price > 0 && i.routable), 'a Jupiter-routable price exists and is not used: ' + id)
    stub.restore()
  }
})
