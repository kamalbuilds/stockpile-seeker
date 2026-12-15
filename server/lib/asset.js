import { cg } from './cg.js'
import { catalog } from './match.js'
import { lastCloseMs, sessionAt } from './session.js'

const MIN_LIQUIDITY_USD = 25_000
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const probes = new Map()

// A $5 USDC quote proves Jupiter can route into this mint right now and gives the real price impact.
async function jupiterProbe(mint) {
  const hit = probes.get(mint)
  if (hit && hit.until > Date.now()) return hit.value
  let value = { routable: false, priceImpactPct: null }
  try {
    const r = await fetch(
      `https://lite-api.jup.ag/swap/v1/quote?inputMint=${USDC}&outputMint=${mint}&amount=5000000&slippageBps=100`,
      { signal: AbortSignal.timeout(5000) },
    )
    const q = r.ok ? await r.json() : null
    if (q?.outAmount && q.outAmount !== '0') value = { routable: true, priceImpactPct: Number(q.priceImpactPct) * 100 }
  } catch {}
  probes.set(mint, { value, until: Date.now() + 60_000 })
  return value
}

export async function getAsset(id) {
  const d = await cg(`/rwas/${encodeURIComponent(id)}?tokens=true&tokenized_market_data=true`, 60_000)
  const sol = (d.tokens || []).filter((t) => t.platforms?.solana)
  const md = d.tokenized_market_data || {}
  const reference = Number(md.current_price) || null

  const onchain = sol.length
    ? (await cg(`/onchain/networks/solana/tokens/multi/${sol.map((t) => t.platforms.solana).join(',')}`, 30_000))
        .data || []
    : []
  const byMint = Object.fromEntries(
    onchain.map((x) => [
      x.attributes.address,
      { ...x.attributes, pool: x.relationships?.top_pools?.data?.[0]?.id?.replace(/^solana_/, '') ?? null },
    ]),
  )

  const issuers = sol
    .map((t) => {
      const a = byMint[t.platforms.solana] || {}
      const price = a.price_usd ? Number(a.price_usd) : null
      return {
        issuer: t.issuer_details?.name || 'Unknown issuer',
        symbol: a.symbol || t.symbol.toUpperCase(),
        name: t.name,
        mint: t.platforms.solana,
        pool: a.pool ?? null,
        decimals: a.decimals ?? null,
        price,
        premiumPct: price && reference ? ((price - reference) / reference) * 100 : null,
        liquidityUsd: a.total_reserve_in_usd ? Number(a.total_reserve_in_usd) : 0,
        volume24hUsd: a.volume_usd?.h24 ? Number(a.volume_usd.h24) : 0,
      }
    })
    .sort((a, b) => b.liquidityUsd - a.liquidityUsd)

  await Promise.all(
    issuers
      .filter((i) => i.price && i.liquidityUsd >= MIN_LIQUIDITY_USD)
      .map(async (i) => Object.assign(i, await jupiterProbe(i.mint))),
  )
  const liquid = issuers.filter((i) => i.routable)
  const best = liquid.length ? liquid.reduce((a, b) => (b.price < a.price ? b : a)) : null

  let chart = []
  let close = null
  if (d.asset_type === 'stock') {
    const c = await cg(`/rwas/${encodeURIComponent(id)}/market_chart?days=7`, 300_000)
    chart = (c.tokenized_prices || []).map(([t, p]) => [t, Number(p.toFixed(4))])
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
    image: d.image?.large || d.image?.small || null,
    brands: catalog[d.id]?.brands || [],
    reference: {
      price: reference,
      change24hPct: Number(md.price_change_percentage_24h) || null,
      change7dPct: Number(md.price_change_percentage_7d_in_currency) || null,
      updatedAt: md.last_updated || null,
    },
    session: d.asset_type === 'stock' ? sessionAt(Date.now()) : null,
    close,
    issuers,
    best: best ? best.mint : null,
    minLiquidityUsd: MIN_LIQUIDITY_USD,
    chart,
    issuerCountAllChains: (d.tokens || []).length,
  }
}
