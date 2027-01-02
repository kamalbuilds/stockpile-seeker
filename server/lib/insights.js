import { cg } from './cg.js'
import { getMintConfigs, multiplierAt, perShare } from './multiplier.js'

export const B58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const GT = '/onchain/networks/solana'
const NOT_A_VENUE = new Set(['ondo_global_markets']) // the issuer's own mint and redeem desk, not an order book
const num = (x) => (x == null || x === '' ? null : Number(x))
const isSymbol = (s) => typeof s === 'string' && s.length <= 12 // DEX tickers carry full token addresses, exchange tickers carry symbols

async function holders(mint) {
  const j = await cg(`${GT}/tokens/${mint}/holders_chart`, 300_000)
  const list = j.data.attributes.token_holders_list.map(([t, n]) => [Date.parse(t), n]).sort((a, b) => a[0] - b[0])
  const [at, count] = list[list.length - 1]
  const weekAgo = at - 7 * 86_400_000
  const base = list.reduce((m, p) => (Math.abs(p[0] - weekAgo) < Math.abs(m[0] - weekAgo) ? p : m), list[0])
  return {
    count,
    baseCount: base[1],
    baseAt: base[0],
    change: count - base[1],
    changePct: ((count - base[1]) / base[1]) * 100,
    at,
    series: list.map((p) => p[1]),
  }
}

async function concentration(mint) {
  const j = await cg(`${GT}/tokens/${mint}/top_holders`, 300_000)
  const hs = j.data.attributes.holders.map((h) => ({
    rank: h.rank,
    address: h.address,
    label: h.label,
    pct: num(h.percentage),
  }))
  const top10Pct = hs.reduce((s, h) => s + h.pct, 0)
  const read =
    top10Pct >= 90
      ? 'Supply sits in a handful of wallets. For tokenized stocks that is usually issuer and liquidity wallets, so the holder count above says more about real adoption than this share does.'
      : top10Pct >= 50
        ? 'A few wallets hold most of the supply. Large sells from them can move the price on thin pools.'
        : 'Supply is spread widely across wallets.'
  return { top10Pct, top1Pct: hs[0]?.pct ?? null, top: hs.slice(0, 5), read }
}

const NO_MULTIPLIER = 'share multiplier unavailable, raw token prices are not shown'

async function tape(pool, mint, cfg) {
  if (!cfg) throw new Error(NO_MULTIPLIER)
  const j = await cg(`${GT}/pools/${pool}/trades`, 20_000)
  const ts = j.data
    .map((t) => ({
      at: Date.parse(t.attributes.block_timestamp),
      kind: t.attributes.kind,
      usd: num(t.attributes.volume_in_usd),
      // The stock side of the swap: price_to for a buy, price_from for a sell. Raw per token, so divided by the multiplier in force at the trade.
      price: perShare(
        num(t.attributes[t.attributes.to_token_address === mint ? 'price_to_in_usd' : 'price_from_in_usd']),
        multiplierAt(cfg, Date.parse(t.attributes.block_timestamp) / 1000),
      ),
    }))
    .sort((a, b) => b.at - a.at)
  if (!ts.length) throw new Error('no trades returned')
  const side = (k) => ts.filter((t) => t.kind === k)
  const sum = (a) => a.reduce((s, t) => s + t.usd, 0)
  return {
    trades: ts.length,
    buys: side('buy').length,
    sells: side('sell').length,
    buyUsd: sum(side('buy')),
    sellUsd: sum(side('sell')),
    spanHours: (ts[0].at - ts[ts.length - 1].at) / 3_600_000,
    lastTradeAt: ts[0].at,
    last: ts.slice(0, 5),
  }
}

async function candles(pool, cfg) {
  if (!cfg) throw new Error(NO_MULTIPLIER)
  const j = await cg(`${GT}/pools/${pool}/ohlcv/hour?limit=48`, 120_000)
  return j.data.attributes.ohlcv_list
    .map(([t, o, h, l, c, v]) => {
      const m = multiplierAt(cfg, t)
      return [t * 1000, o / m, h / m, l / m, c / m, v]
    })
    .sort((a, b) => a[0] - b[0])
}

// Cheapest exchange with a real order book: at least $2K of depth inside 2% on both sides and $5K of 24h volume.
// The tickers cover every issuer's token of the company, so only those of the token with this mint are compared.
async function exchanges(id, mint) {
  const [d, j] = await Promise.all([
    cg(`/rwas/${encodeURIComponent(id)}?tokens=true&tokenized_market_data=true`, 60_000),
    cg(`/rwas/${encodeURIComponent(id)}/tickers?depth=true`, 60_000),
  ])
  const coin = (d.tokens || []).find((t) => t.platforms?.solana === mint)?.id
  if (!coin) throw new Error('this token is not listed for the company')
  const venues = j.tickers
    .filter(
      (t) =>
        t.coin_id === coin && isSymbol(t.base) && isSymbol(t.target) && !NOT_A_VENUE.has(t.market.identifier) && !t.is_stale && !t.is_anomaly,
    )
    .map((t) => ({
      venue: t.market.name,
      pair: `${t.base}/${t.target}`,
      price: t.converted_last.usd,
      spreadPct: num(t.bid_ask_spread_percentage),
      depthUsd: Math.min(t.cost_to_move_up_usd ?? 0, t.cost_to_move_down_usd ?? 0),
      volumeUsd: t.converted_volume.usd,
    }))
    .filter((v) => v.depthUsd >= 2000 && v.volumeUsd >= 5000)
  if (!venues.length) throw new Error('no exchange with usable depth')
  const best = venues.reduce((a, b) => (b.price < a.price ? b : a))
  return { best, venues: venues.length }
}

async function smartMoney(mint) {
  const j = await cg(`${GT}/tokens/${mint}/top_traders`, 600_000)
  const ts = j.data.attributes.traders
  const pnl = ts.map((t) => num(t.realized_pnl_usd))
  return {
    traders: ts.length,
    inProfit: pnl.filter((p) => p > 0).length,
    exited: ts.filter((t) => num(t.total_sell_token_amount) > num(t.total_buy_token_amount)).length,
    biggestPnlUsd: Math.max(...pnl),
    totalPnlUsd: pnl.reduce((s, p) => s + p, 0),
  }
}

// Issuer powers come from the mint account on Solana. CoinGecko returns null for them on Token-2022 mints, so it is never used here.
function issuerPowers(auth) {
  const can = [
    auth.freeze && 'freeze your balance',
    auth.pause && 'pause all transfers',
    auth.delegate && 'move tokens out of any wallet',
  ].filter(Boolean)
  if (!can.length) return 'No freeze, pause or transfer authority is set on this mint, so the issuer cannot freeze or move your balance.'
  const list = can.length > 1 ? `${can.slice(0, -1).join(', ')} and ${can[can.length - 1]}` : can[0]
  return `The issuer can ${list}. That is standard for regulated stock tokens: it lets the issuer comply with sanctions and court orders.`
}

async function tokenFacts(mint, cfg) {
  const a = (await cg(`${GT}/tokens/${mint}/info`, 3_600_000)).data.attributes
  const auth = cfg?.auth
  // An unread mint must hide the card: installed apps print "none" for a null authority.
  if (!auth) throw new Error('mint authorities unavailable from Solana')
  return {
    name: a.name,
    freezeAuthority: auth.freeze,
    mintAuthority: auth.mint,
    websites: (a.websites || []).slice(0, 3),
    twitter: a.twitter_handle || null,
    verified: a.gt_verified === true,
    score: num(a.gt_score),
    note: issuerPowers(auth),
  }
}

async function fx(cur) {
  const j = await cg(`/simple/price?ids=usd-coin&vs_currencies=${cur}`, 120_000)
  const rate = j['usd-coin']?.[cur]
  if (!rate) throw new Error(`no USDC rate in ${cur}`)
  return { cur: cur.toUpperCase(), rate }
}

async function poolOf(mint) {
  const j = await cg(`${GT}/tokens/multi/${mint}`, 60_000)
  return j.data?.[0]?.relationships?.top_pools?.data?.[0]?.id?.replace(/^solana_/, '')
}

const part = (fn) =>
  fn().then(
    (data) => ({ ok: true, data }),
    (e) => ({ ok: false, error: String(e.message || e) }),
  )

export async function getInsights({ id, mint, pool, cur }) {
  const [resolved, cfgs] = await Promise.all([pool || poolOf(mint).catch(() => null), getMintConfigs([mint])])
  pool = resolved
  const cfg = cfgs.get(mint) ?? null
  const need = (k, fn) => (k ? part(fn) : Promise.resolve({ ok: false, error: 'no pool for this token' }))
  const [h, c, t, k, x, s, f, fxr] = await Promise.all([
    part(() => holders(mint)),
    part(() => concentration(mint)),
    need(pool, () => tape(pool, mint, cfg)),
    need(pool, () => candles(pool, cfg)),
    part(() => exchanges(id, mint)),
    part(() => smartMoney(mint)),
    part(() => tokenFacts(mint, cfg)),
    cur ? part(() => fx(cur)) : Promise.resolve({ ok: false, error: 'no currency requested' }),
  ])
  return {
    holders: h,
    concentration: c,
    tape: t,
    candles: k,
    exchanges: x,
    smartMoney: s,
    token: f,
    fx: fxr,
    pool: pool || null,
  }
}
