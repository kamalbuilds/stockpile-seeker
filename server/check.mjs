// Self-check: node check.mjs (needs COINGECKO_API_KEY). Exits non-zero on any failed assertion.
import assert from 'node:assert/strict'
import { matchCompany, searchCompanies } from './lib/match.js'
import { lastCloseMs, sessionAt } from './lib/session.js'
import { getAsset } from './lib/asset.js'
import { getInsights } from './lib/insights.js'
import { getDiscover, getWallet } from './lib/wallet.js'
import insightsRoute from './api/insights.js'
import walletRoute from './api/wallet.js'

assert.equal(matchCompany('COCA-COLA SERVICES SA/NV')?.id, 'coca-cola')
assert.equal(matchCompany(null, 'Oreo', 'Oreo Original')?.id, 'mondelez-international')
assert.equal(matchCompany('Prescott Farms'), null)
assert.equal(matchCompany('Head & Shoulders')?.id, 'procter-gamble')
assert.ok(searchCompanies('nvid').some((c) => c.id === 'nvidia'))

const sat = Date.UTC(2026, 11, 12, 18) // Sat 13:00 ET
assert.equal(sessionAt(sat), 'CLOSED')
assert.equal(sessionAt(Date.UTC(2026, 11, 14, 15)), 'OPEN') // Mon 10:00 ET
assert.equal(new Date(lastCloseMs(sat)).toISOString(), '2026-12-11T21:00:00.000Z') // Fri 16:00 ET
assert.equal(new Date(lastCloseMs(Date.UTC(2026, 11, 28, 15))).toISOString(), '2026-12-24T21:00:00.000Z') // skips Christmas

const nv = await getAsset('nvidia')
assert.ok(nv.issuers.length >= 2, 'nvidia has several Solana issuers')
assert.ok(nv.best, 'a liquid issuer is picked')
assert.ok(nv.chart.length > 100 && nv.close, 'chart and last close present')

// Live CoinGecko-backed insights for Coca-Cola xStock (KOx), every section asserted on real values.
const KO = {
  id: 'coca-cola',
  mint: 'XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ',
  pool: 'HwFVDs5f79oZk1J8QH9oc8t3VA5VrWDCGWHihj747xGC',
  cur: 'inr',
}
const ko = await getAsset(KO.id)
assert.ok(
  ko.issuers.some((i) => i.mint === KO.mint && i.pool === KO.pool),
  'asset exposes the top pool per issuer',
)
const ins = await getInsights(KO)
for (const [k, v] of Object.entries(ins)) if (k !== 'pool') assert.ok(v.ok, `insights.${k} failed: ${v.error}`)
const h = ins.holders.data
assert.ok(
  h.count > 1000 && h.baseCount > 1000 && Math.abs(h.changePct) < 50 && h.at - h.baseAt > 5 * 86_400_000,
  'holders now vs a week ago',
)
const cc = ins.concentration.data
assert.ok(
  cc.top10Pct > 0 && cc.top10Pct <= 100.01 && cc.top.length === 5 && cc.read.length > 20,
  'top-10 concentration',
)
const tp = ins.tape.data
assert.ok(
  tp.trades > 20 &&
    tp.buys + tp.sells === tp.trades &&
    tp.buyUsd > 0 &&
    tp.sellUsd > 0 &&
    Date.now() - tp.lastTradeAt < 48 * 3_600_000,
  'live tape',
)
const cd = ins.candles.data
assert.ok(
  cd.length === 48 &&
    cd.every(([t, o, hi, lo, c]) => hi >= lo && hi >= o && hi >= c && lo <= o && lo <= c) &&
    cd[47][0] > cd[0][0],
  '48 valid hourly candles',
)
const ex = ins.exchanges.data
assert.ok(
  ex.venues >= 1 &&
    ex.best.price > 10 &&
    ex.best.depthUsd >= 2000 &&
    Math.abs(ex.best.price / ko.reference.price - 1) < 0.1,
  'exchange price within 10% of reference',
)
const sm = ins.smartMoney.data
assert.ok(sm.traders >= 5 && sm.inProfit <= sm.traders && sm.biggestPnlUsd > 1000, 'smart money')
assert.ok(ins.token.data.websites.some((w) => w.includes('xstocks')) && ins.token.data.note.length > 20, 'token facts')
assert.ok(ins.fx.data.cur === 'INR' && ins.fx.data.rate > 50 && ins.fx.data.rate < 200, 'USDC in INR')
const ins2 = await getInsights({ ...KO, pool: undefined, cur: undefined })
assert.equal(ins2.pool, KO.pool, 'pool resolves from the mint')
assert.equal(ins2.fx.ok, false, 'fx is optional and isolated')

// A section that fails must not take the others down.
const iso = await getInsights({ ...KO, mint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', cur: 'zzz' })
assert.equal(iso.fx.ok, false)
assert.equal(iso.exchanges.ok, true, 'exchanges does not depend on the mint')

const wallet = await getWallet('2nMHvy2QDvWLrhZVm9kNWNHiVgusMEpu6McV58n1SFxk')
const kox = wallet.holdings.find((x) => x.mint === KO.mint)
assert.ok(
  kox && kox.assetId === 'coca-cola' && kox.avgBuyUsd > 50 && kox.boughtQty > 0 && kox.price > 50,
  'wallet holds KOx with cost basis',
)
assert.ok(
  wallet.holdings.every((x) => x.assetId) && !wallet.holdings.some((x) => x.symbol === 'USDC'),
  'only catalog stocks, no USDC',
)
const FW = 'D6qmg2xRab2eMs6yj39Rt8raJKcdboNp2r7YHyksnuQB' // never swapped, holds KOx by transfer
const noSwaps = await getWallet(FW, [KO.mint, 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'])
assert.equal(noSwaps.holdings.length, 1, 'transferred stock shows without swap history, USDC filtered')
assert.ok(noSwaps.holdings[0].mint === KO.mint && noSwaps.holdings[0].avgBuyUsd === null && noSwaps.holdings[0].price > 50, 'no cost basis is null, not zero')
const disc = await getDiscover()
assert.ok(
  disc.length >= 5 &&
    disc.every((d) => d.price > 0 && d.brands.length) &&
    disc[0].volumeUsd >= disc[disc.length - 1].volumeUsd,
  'discover',
)

// Route validation answers 400 before any CoinGecko call.
const call = async (route, query) => {
  const out = {}
  await route(
    { query },
    { setHeader() {}, status: (s) => ({ json: (b) => Object.assign(out, { status: s, body: b }) }) },
  )
  return out
}
assert.equal((await call(insightsRoute, { id: 'Coca Cola', mint: KO.mint })).status, 400)
assert.equal((await call(insightsRoute, { id: 'coca-cola', mint: 'not-a-mint' })).status, 400)
assert.equal((await call(insightsRoute, { id: 'coca-cola', mint: KO.mint, cur: 'rupees' })).status, 400)
assert.equal((await call(walletRoute, { address: '../etc' })).status, 400)
assert.equal((await call(insightsRoute, KO)).status, 200)

console.log(JSON.stringify({ ...nv, chart: nv.chart.length }, null, 1))
console.log(
  JSON.stringify({
    holders: h.count,
    change7d: h.change,
    top10: cc.top10Pct,
    tape: [tp.buys, tp.sells],
    cex: ex.best.venue + ' ' + ex.best.price,
    sm: [sm.inProfit, sm.exited],
    wallet: kox.unrealizedPnlUsd,
    discover: disc.map((d) => d.symbol),
  }),
)
console.log('ALL CHECKS PASS')
