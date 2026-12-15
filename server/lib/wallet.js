import { cg } from './cg.js'
import { catalog } from './match.js'

const num = (x) => (x == null || x === '' ? 0 : Number(x))
let index

// mint -> catalog company, built from CoinGecko's own RWA token list so new issuers appear without a deploy.
function mintIndex() {
  index ||= Promise.all(
    Object.entries(catalog)
      .filter(([, c]) => c.onSolana)
      .map(async ([id, c]) => {
        const d = await cg(`/rwas/${id}?tokens=true`, 3_600_000)
        return (d.tokens || [])
          .filter((t) => t.platforms?.solana)
          .map((t) => [t.platforms.solana, { assetId: id, company: c.name, issuer: t.issuer_details?.name || null }])
      }),
  ).then(
    (rows) => new Map(rows.flat()),
    (e) => ((index = null), Promise.reject(e)),
  )
  return index
}

export async function getWallet(address) {
  const [idx, pnl] = await Promise.all([mintIndex(), cg(`/onchain/wallets/${address}/pnl?networks=solana`, 60_000)])
  const stats = (pnl.data?.attributes?.token_stats || []).filter((t) => idx.has(t.address))
  const prices = {}
  for (let i = 0; i < stats.length; i += 30) {
    const mints = stats.slice(i, i + 30).map((t) => t.address)
    const j = await cg(`/onchain/networks/solana/tokens/multi/${mints.join(',')}`, 30_000)
    for (const d of j.data || []) prices[d.attributes.address] = num(d.attributes.price_usd)
  }
  const holdings = stats.map((t) => ({
    mint: t.address,
    symbol: t.symbol,
    decimals: t.decimals,
    ...idx.get(t.address),
    price: prices[t.address] || null,
    avgBuyUsd: num(t.average_buy_price_usd),
    boughtQty: num(t.total_buy_token_amount),
    soldQty: num(t.total_sell_token_amount),
    realizedPnlUsd: num(t.realized_pnl_usd),
    unrealizedPnlUsd: t.unrealized_pnl_usd == null ? null : num(t.unrealized_pnl_usd),
  }))
  return {
    address,
    holdings,
    realizedPnlUsd: holdings.reduce((s, h) => s + h.realizedPnlUsd, 0),
    unrealizedPnlUsd: holdings.reduce((s, h) => s + (h.unrealizedPnlUsd ?? 0), 0),
  }
}

export async function getDiscover() {
  const rows = await cg('/rwas/markets', 120_000)
  return rows
    .filter((r) => catalog[r.id]?.onSolana && r.tokenized_market_data)
    .map((r) => ({
      id: r.id,
      name: r.name,
      symbol: r.symbol.toUpperCase(),
      type: r.asset_type,
      image: r.image,
      price: r.tokenized_market_data.current_price,
      change24hPct: r.tokenized_market_data.price_change_percentage_24h,
      volumeUsd: r.tokenized_market_data.total_volume,
      brands: catalog[r.id].brands.slice(0, 3),
    }))
    .sort((a, b) => b.volumeUsd - a.volumeUsd)
    .slice(0, 8)
}
