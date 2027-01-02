// Self-check: node check.mjs. Exits non-zero on any failed assertion.
// Without COINGECKO_API_KEY only the live checks against public Solana RPC, Jupiter and CoinGecko's public RWA data run, and the rest are listed as skipped.
import assert from 'node:assert/strict'
import { matchCompany, searchCompanies } from './lib/match.js'
import { lastCloseMs, sessionAt } from './lib/session.js'
import { getAsset } from './lib/asset.js'
import { buyer } from './lib/countries.js'
import { getInsights } from './lib/insights.js'
import { getDiscover, getWallet } from './lib/wallet.js'
import { quote, sell } from './lib/jupiter.js'
import { getMintConfigs, multiplierAt } from './lib/multiplier.js'
import insightsRoute from './api/insights.js'
import walletRoute from './api/wallet.js'
import basketRoute from './api/basket.js'

assert.equal(matchCompany('COCA-COLA SERVICES SA/NV')?.id, 'coca-cola')
assert.equal(matchCompany(null, 'Oreo', 'Oreo Original')?.id, 'mondelez-international')
assert.equal(matchCompany('Prescott Farms'), null)
assert.equal(matchCompany('Head & Shoulders')?.id, 'procter-gamble')
assert.ok(searchCompanies('nvid').some((c) => c.id === 'nvidia'))

const sat = Date.UTC(2026, 11, 12, 18) // Sat 13:00 ET
assert.equal(sessionAt(sat), 'CLOSED')
assert.equal(sessionAt(Date.UTC(2026, 11, 14, 15)), 'OPEN') // Mon 10:00 ET
assert.equal(new Date(lastCloseMs(sat)).toISOString(), '2026-12-11T21:00:00.000Z') // Fri 16:00 ET
assert.equal(new Date(lastCloseMs(Date.UTC(2026, 11, 28, 15))).toISOString(), '2026-12-24T18:00:00.000Z') // skips Christmas

const DE = buyer({ headers: { 'x-vercel-ip-country': 'DE' }, query: {} })
// Route validation answers 400 before any network call.
const call = async (route, query, country) => {
  const out = {}
  await route(
    { query, headers: country ? { 'x-vercel-ip-country': country } : {} },
    { setHeader() {}, status: (s) => ({ json: (b) => Object.assign(out, { status: s, body: b }) }) },
  )
  return out
}
assert.equal((await call(basketRoute, { ids: 'not-a-company', micros: '1000000' }, 'DE')).status, 400)
assert.equal((await call(basketRoute, { ids: 'netflix', micros: '1.5' }, 'DE')).status, 400)
assert.equal((await call(basketRoute, { ids: 'netflix', micros: '5000000' })).status, 503, 'an unread country is refused')
for (const c of ['US', 'GB', 'CA', 'AU', 'IN']) assert.equal((await call(basketRoute, { ids: 'netflix', micros: '5000000' }, c)).status, 451, c)

// Live, no CoinGecko key: multipliers read from mainnet, share prices from Jupiter quotes, references from CoinGecko's public RWA API.
const NFLXX = 'XsEH7wWfJJu2ZT3UCFeVfALnVA6CP5ur7Ee11KmzVpL' // 10x split, multiplier 1 then 10 from 1763337300
const SPYX = 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W'
const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const near = (a, b, pct) => Math.abs(a / b - 1) * 100 <= pct
// The keyless public API rate-limits per minute: wait out a 429 instead of failing.
const pub = async (path) => {
  for (let tries = 0; ; tries++) {
    const r = await fetch('https://api.coingecko.com/api/v3' + path)
    if (r.status === 429 && tries < 4) {
      await new Promise((ok) => setTimeout(ok, 20_000))
      continue
    }
    assert.ok(r.ok, 'public CoinGecko ' + r.status + ' on ' + path.split('?')[0])
    return r.json()
  }
}
const cfgs = await getMintConfigs([NFLXX, SPYX, USDC_MINT, '11111111111111111111111111111111'])
const now = Date.now() / 1000
const scaling = ({ decimals, current, next, effectiveAt }) => ({ decimals, current, next, effectiveAt })
assert.deepEqual(scaling(cfgs.get(NFLXX)), { decimals: 8, current: 1, next: 10, effectiveAt: 1763337300 })
assert.equal(multiplierAt(cfgs.get(NFLXX), now), 10)
assert.ok(cfgs.get(SPYX).decimals === 8 && multiplierAt(cfgs.get(SPYX), now) > 1 && multiplierAt(cfgs.get(SPYX), now) < 1.2, 'SPYx accrues a multiplier just over 1')
assert.deepEqual(scaling(cfgs.get(USDC_MINT)), { decimals: 6, current: 1, next: 1, effectiveAt: 0 })
assert.equal(cfgs.get('11111111111111111111111111111111'), null, 'a non-mint account has no multiplier')

const sharePrice = async (mint, micros) => {
  const cfg = cfgs.get(mint)
  const q = await quote(mint, micros)
  // How thin the pool is belongs to the market: the limit itself is asserted on /api/basket below.
  assert.ok(q.routable, 'Jupiter routes ' + mint + ' at $' + micros / 1e6)
  return micros / 1e6 / ((Number(q.outAmount) / 10 ** cfg.decimals) * multiplierAt(cfg, now))
}
// What selling the bought shares straight back to USDC on Jupiter costs. The market sets it, so only a nonsense value fails here: the 2% limit itself is asserted on /api/basket below.
const roundTrip = async (mint, micros) => {
  const back = await sell(mint, (await quote(mint, micros)).outAmount)
  assert.ok(back.routable, 'Jupiter quotes selling ' + mint + ' back')
  return ((micros - Number(back.outAmount)) / micros) * 100
}
const nflxRoundTrip = await roundTrip(NFLXX, 5_000_000)
const spyRoundTrip = await roundTrip(SPYX, 50_000_000)
assert.ok(nflxRoundTrip > -1 && nflxRoundTrip < 20 && spyRoundTrip > -1 && spyRoundTrip < 20, 'round trip loss: NFLXx ' + nflxRoundTrip + '%, SPYx ' + spyRoundTrip + '%')
console.log('round trip loss: NFLXx $5 ' + nflxRoundTrip.toFixed(2) + '%, SPYx $50 ' + spyRoundTrip.toFixed(2) + '%')
const nflxRef = Number((await pub('/rwas/netflix?tokenized_market_data=true')).tokenized_market_data.current_price)
const nflxShare = await sharePrice(NFLXX, 5_000_000)
assert.ok(near(nflxShare, nflxRef, 5), 'NFLXx $5 quote is a per-share price near the reference, not 10x: ' + nflxShare + ' vs ' + nflxRef)

const spy = await pub('/rwas/spdr-s-p-500-etf-trust?tokens=true&tokenized_market_data=true')
const spyRef = Number(spy.tokenized_market_data.current_price)
const spyMints = spy.tokens.filter((t) => t.platforms?.solana).map((t) => t.platforms.solana)
assert.ok(spyMints.includes(SPYX), 'CoinGecko lists SP500 xStock for SPY on Solana')
const spyCfgs = await getMintConfigs(spyMints)
assert.ok([...spyCfgs.values()].every((c) => c && c.decimals > 0), 'every CoinGecko SPY Solana token is a mint onchain')
assert.ok(near(await sharePrice(SPYX, 50_000_000), spyRef, 3), 'SPYx $50 quote is a per-share price near the SPY reference')

// CoinGecko's tokenized_market_data.current_price (used by /api/discover and /api/prices) is per share, not per raw token.
const mk = (await pub('/rwas/markets')).find((r) => r.id === 'netflix')
assert.ok(near(mk.tokenized_market_data.current_price, nflxShare, 5), 'discover price is per share')
// Exchange tickers for the same token quote per share. This is the coin tickers endpoint, /rwas/{id}/tickers needs the paid key.
const tick = (await pub('/coins/netflix-xstock/tickers')).tickers.filter((t) => !t.is_stale && !t.is_anomaly)
assert.ok(tick.length && tick.every((t) => near(t.converted_last.usd, nflxShare, 5)), 'exchange tickers are per share')

if (!process.env.COINGECKO_API_KEY) {
  console.log('SKIPPED, no COINGECKO_API_KEY: getAsset, getInsights, getWallet, getDiscover, /api/insights, /api/basket live legs, /rwas/{id}/tickers')
  console.log('KEYLESS LIVE CHECKS PASS')
  process.exit(0)
}

const nv = await getAsset('nvidia', DE)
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
const ko = await getAsset(KO.id, DE)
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

assert.equal((await call(insightsRoute, { id: 'Coca Cola', mint: KO.mint })).status, 400)
assert.equal((await call(insightsRoute, { id: 'coca-cola', mint: 'not-a-mint' })).status, 400)
assert.equal((await call(insightsRoute, { id: 'coca-cola', mint: KO.mint, cur: 'rupees' })).status, 400)
assert.equal((await call(walletRoute, { address: '../etc' })).status, 400)
assert.equal((await call(insightsRoute, KO)).status, 200)

// Everything the API returns is per share. NFLXx has a 10x multiplier, so a raw price would be ten times the reference.
const nf = await getAsset('netflix', DE)
const nfx = nf.issuers.find((i) => i.mint === NFLXX)
assert.equal(nfx.multiplier, 10)
assert.ok(near(nfx.price, nf.reference.price, 10), 'asset issuer price is per share')
assert.ok(kox.multiplier > 0 && near(kox.price, ko.reference.price, 10), 'wallet price is per share')
const nfIns = await getInsights({ id: 'netflix', mint: NFLXX, pool: nfx.pool })
assert.ok(nfIns.candles.ok && near(nfIns.candles.data.at(-1)[4], nf.reference.price, 10), 'candles are per share')
assert.ok(nfIns.tape.ok && nfIns.tape.data.last.every((t) => near(t.price, nf.reference.price, 10)), 'tape prices are per share, buys and sells')
if (nfIns.exchanges.ok) assert.ok(near(nfIns.exchanges.data.best.price, nf.reference.price, 10), '/rwas/{id}/tickers prices are per share')
const bsk = await call(basketRoute, { ids: 'netflix,nvidia', micros: '3000000,2000000', index: '1000000' }, 'DE')
assert.equal(bsk.status, 200)
const [bn, bv] = bsk.body.legs
assert.ok((bn.buyable || /over \d%/.test(bn.reason)) && bn.multiplier === 10 && near(bn.price, nf.reference.price, 5), 'basket leg is priced per share from a live quote, and a thin pool says so')
assert.ok(bv.mint && near(bv.price, nv.reference.price, 5), 'second basket leg is near its reference')
assert.ok(bsk.body.index.buyable && near(bsk.body.index.price, spyRef, 5), 'S&P 500 index leg is buyable and near the SPY reference')
assert.ok(spyMints.includes(bsk.body.index.mint), 'index mint is one of CoinGecko\'s SPY Solana tokens')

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
