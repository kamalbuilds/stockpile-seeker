import { cg } from './cg.js'
import { jupiterPrices } from './jupiter.js'
import { getMintConfigs, multiplierAt, perShare } from './multiplier.js'
import { catalog } from './match.js'
import { lastCloseMs, sessionAt } from './session.js'

export const MIN_LIQUIDITY_USD = 25_000
const MAX_UNKNOWN_GAP_PCT = 5

// A reference price is a positive finite number per share. Anything else is no reference.
const positive = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null)

// SOL in USD from CoinGecko's own price, with CoinGecko's update time. Never a Jupiter quote: the SOL spent on a buy is checked against it.
// A failed or unusable answer is null and never fails the asset.
export async function solReference() {
  const s = (await cg('/simple/price?ids=solana&vs_currencies=usd&include_last_updated_at=true', 30_000).catch(() => null))?.solana
  const price = positive(s?.usd)
  const at = positive(s?.last_updated_at)
  return price && at ? { price, source: 'coingecko', at: new Date(at * 1000).toISOString() } : null
}

// Issuer rows for one RWA. Prices are per share: CoinGecko's onchain price is per raw token, the mint's multiplier turns raw into shares.
// live: also ask Jupiter which of the deep pools it prices. A basket does not need it: it measures the tokens it offers.
export async function getIssuers(id, live = true) {
  const d = await cg(`/rwas/${encodeURIComponent(id)}?tokens=true&tokenized_market_data=true`, 60_000)
  const sol = (d.tokens || []).filter((t) => t.platforms?.solana)
  const md = d.tokenized_market_data || {}
  // CoinGecko's all-issuer tokenized price per share. Never a Jupiter quote: a swap cannot be checked against its own route.
  const reference = positive(md.current_price)
  const referenceAt = reference ? md.last_updated || null : null

  const [onchain, cfgs] = await Promise.all([
    sol.length
      ? cg(`/onchain/networks/solana/tokens/multi/${sol.map((t) => t.platforms.solana).join(',')}`, 30_000).then((j) => j.data || [])
          .catch(() => []) // no onchain read means no price, no pool: such an issuer is never routable
      : [],
    getMintConfigs(sol.map((t) => t.platforms.solana)),
  ])
  const byMint = Object.fromEntries(
    onchain.map((x) => [
      x.attributes.address,
      { ...x.attributes, pool: x.relationships?.top_pools?.data?.[0]?.id?.replace(/^solana_/, '') ?? null },
    ]),
  )

  const now = Date.now() / 1000
  const issuers = sol
    .map((t) => {
      const a = byMint[t.platforms.solana] || {}
      const cfg = cfgs.get(t.platforms.solana) ?? null
      const multiplier = multiplierAt(cfg, now)
      return {
        issuer: t.issuer_details?.name || 'Unknown issuer',
        symbol: a.symbol || t.symbol.toUpperCase(),
        name: t.name,
        mint: t.platforms.solana,
        pool: a.pool ?? null,
        decimals: cfg ? cfg.decimals : (a.decimals ?? null),
        multiplier,
        price: perShare(a.price_usd ? Number(a.price_usd) : null, multiplier),
        premiumPct: null,
        routable: false,
        priceImpactPct: null,
        liquidityUsd: a.total_reserve_in_usd ? Number(a.total_reserve_in_usd) : 0,
        volume24hUsd: a.volume_usd?.h24 ? Number(a.volume_usd.h24) : 0,
      }
    })
    .sort((a, b) => b.liquidityUsd - a.liquidityUsd)

  // A pool deep enough on CoinGecko that Jupiter does not price is a stale pool: no route and no premium.
  // When Jupiter says nothing the pool stands only near the reference: the app still builds and proves the swap itself before it offers one.
  const deep = issuers.filter((i) => i.price && i.liquidityUsd >= MIN_LIQUIDITY_USD)
  const priced = deep.length && live ? await jupiterPrices(deep.map((i) => i.mint)) : new Map()
  for (const i of deep) {
    i.routable = priced.get(i.mint) ?? (reference !== null && Math.abs(i.price / reference - 1) * 100 <= MAX_UNKNOWN_GAP_PCT)
    if (i.routable && reference) i.premiumPct = ((i.price - reference) / reference) * 100
  }
  return { d, md, reference, referenceAt, issuers }
}

// buyer comes from countries.js: an issuer it does not allow is shown with its price and never offered for buying.
// old: this version of the app can no longer trade, so it is offered nothing and keeps its prices.
export async function getAsset(id, buyer, old = false) {
  const [{ d, md, reference, issuers }, solRef] = await Promise.all([getIssuers(id), solReference()])
  for (const i of issuers) i.buy = buyer.allows(i.issuer)
  // best is the only issuer an app offers to buy, installed v0.3.0 included: with none allowed it offers nothing.
  const liquid = issuers.filter((i) => i.routable && i.buy)
  const best = liquid.length && !old ? liquid.reduce((a, b) => (b.price < a.price ? b : a)) : null

  let chart = []
  let close = null
  if (d.asset_type === 'stock') {
    const c = await cg(`/rwas/${encodeURIComponent(id)}/market_chart?days=7`, 300_000).catch(() => null)
    chart = (c?.tokenized_prices || []).map(([t, p]) => [t, Number(p.toFixed(4))])
    const closeAt = lastCloseMs()
    const nearest = chart.reduce(
      (acc, pt) => (Math.abs(pt[0] - closeAt) < Math.abs((acc?.[0] ?? Infinity) - closeAt) ? pt : acc),
      null,
    )
    if (nearest && Math.abs(nearest[0] - closeAt) <= 90 * 60_000) {
      // Same series on both sides: CoinGecko's all-issuer tokenized price now vs at the close.
      close = {
        at: closeAt,
        price: nearest[1],
        movePct: reference ? ((reference - nearest[1]) / nearest[1]) * 100 : null,
      }
    }
  }

  return {
    id: d.id,
    name: d.name,
    symbol: d.symbol?.toUpperCase(),
    type: d.asset_type,
    image: d.asset_type === 'commodity' ? null : d.image?.large || d.image?.small || null,
    brands: catalog[d.id]?.brands || [],
    reference: {
      price: reference,
      source: reference ? 'coingecko' : null,
      change24hPct: Number(md.price_change_percentage_24h) || null,
      change7dPct: Number(md.price_change_percentage_7d_in_currency) || null,
      updatedAt: md.last_updated || null,
    },
    session: d.asset_type === 'stock' ? sessionAt(Date.now()) : null,
    close,
    solReference: solRef,
    issuers,
    best: best ? best.mint : null,
    buyRefusal: buyer.refusal,
    minLiquidityUsd: MIN_LIQUIDITY_USD,
    chart,
    issuerCountAllChains: (d.tokens || []).length,
  }
}
