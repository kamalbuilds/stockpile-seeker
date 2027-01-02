import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { getDiscover, getWallet } from '../lib/wallet.js'
import { RPC, mint, rpc, stubFetch } from './_stub.mjs'

let stub
afterEach(() => stub?.restore())

const XSTOCK = 'XsEH7wWfJJu2ZT3UCFeVfALnVA6CP5ur7Ee11KmzVpL'
const LOST = 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W'
const WALLET = '2nMHvy2QDvWLrhZVm9kNWNHiVgusMEpu6McV58n1SFxk'
const SPLIT = { multiplier: '1', newMultiplier: '10', newMultiplierEffectiveTimestamp: 1763337300 }
const tok = (m) => ({ id: m, symbol: 't', name: 't', platforms: { solana: m }, issuer_details: { name: 'xStocks' } })
const stat = (address, avg) => ({ address, symbol: 'T', decimals: 8, average_buy_price_usd: avg, total_buy_token_amount: '0.05', total_sell_token_amount: '0.01', realized_pnl_usd: '1.5', unrealized_pnl_usd: '0.3' })

test('wallet prices and quantities are per share, dollar PnL is untouched, unreadable multiplier is null', async () => {
  stub = stubFetch([
    [RPC, rpc({ [XSTOCK]: mint(8, SPLIT) })],
    [/\/rwas\/netflix\?tokens=true/, () => ({ tokens: [tok(XSTOCK)] })],
    [/\/rwas\/tesla\?tokens=true/, () => ({ tokens: [tok(LOST)] })],
    [/\/rwas\/[a-z0-9-]+\?tokens=true/, () => ({ tokens: [] })],
    [/onchain\/wallets\/\w+\/pnl/, () => ({ data: { attributes: { token_stats: [stat(XSTOCK, '640'), stat(LOST, '700')] } } })],
    [/onchain\/networks\/solana\/tokens\/multi\//, () => ({
      data: [
        { attributes: { address: XSTOCK, symbol: 'NFLXx', decimals: 8, price_usd: '646.31' } },
        { attributes: { address: LOST, symbol: 'SPYx', decimals: 8, price_usd: '738.9' } },
      ],
    })],
  ])
  const w = await getWallet(WALLET)
  const x = w.holdings.find((h) => h.mint === XSTOCK)
  assert.equal(x.multiplier, 10)
  assert.ok(Math.abs(x.price - 64.631) < 1e-9)
  assert.ok(Math.abs(x.avgBuyUsd - 64) < 1e-9)
  assert.ok(Math.abs(x.boughtQty - 0.5) < 1e-9)
  assert.ok(Math.abs(x.soldQty - 0.1) < 1e-9)
  assert.equal(x.realizedPnlUsd, 1.5)
  assert.equal(x.unrealizedPnlUsd, 0.3)
  const lost = w.holdings.find((h) => h.mint === LOST)
  assert.equal(lost.multiplier, null)
  assert.equal(lost.price, null)
  assert.equal(lost.avgBuyUsd, null)
  assert.equal(lost.boughtQty, null)
  assert.equal(lost.soldQty, null)
  assert.equal(lost.realizedPnlUsd, 1.5)
})

test('discover shows no logo for a commodity: the price data sends one issuer token logo for gold', async () => {
  const row = (id, asset_type) => ({ id, name: id, symbol: id, asset_type, image: 'https://img/' + id, tokenized_market_data: { current_price: 1, total_volume: 1 } })
  const real = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify([row('gold', 'commodity'), row('apple', 'stock')]))
  try {
    const out = await getDiscover()
    assert.deepEqual(out.map((a) => [a.id, a.image]).sort(), [['apple', 'https://img/apple'], ['gold', null]])
  } finally {
    globalThis.fetch = real
  }
})
