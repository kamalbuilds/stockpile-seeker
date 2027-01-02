import { cg } from './cg.js'
import { catalog } from './match.js'
import { getMultipliers, perShare } from './multiplier.js'

const num = (x) => (x == null || x === '' ? 0 : Number(x))
let index

// mint -> catalog company, built from CoinGecko's own RWA token list so new issuers appear without a deploy.
export function mintIndex() {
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

// held: mints the wallet's token accounts report, so tokens that arrived by transfer (no swap history, no cost basis) still show.
export async function getWallet(address, held = []) {
  const noHistory = (e) => (/ 404 /.test(e.message) ? { data: { attributes: { token_stats: [] } } } : Promise.reject(e))
  const [idx, pnl] = await Promise.all([mintIndex(), cg(`/onchain/wallets/${address}/pnl?networks=solana`, 60_000).catch(noHistory)])
  const stats = new Map((pnl.data?.attributes?.token_stats || []).filter((t) => idx.has(t.address)).map((t) => [t.address, t]))
  const mints = [...new Set([...stats.keys(), ...held.filter((m) => idx.has(m))])]
  const live = {}
  const readLive = async () => {
    for (let i = 0; i < mints.length; i += 30) {
      const j = await cg(`/onchain/networks/solana/tokens/multi/${mints.slice(i, i + 30).join(',')}`, 30_000)
      for (const d of j.data || []) live[d.attributes.address] = d.attributes
    }
  }
  const [, mults] = await Promise.all([readLive(), getMultipliers(mints)])
  // CoinGecko prices and quantities are per raw token. The mint's multiplier turns them into shares; with no multiplier they are null, never raw.
  const holdings = mints.map((mint) => {
    const t = stats.get(mint)
    const a = live[mint] || {}
    const multiplier = mults.get(mint) ?? null
    return {
      mint,
      symbol: t?.symbol || a.symbol,
      decimals: t?.decimals ?? a.decimals,
      ...idx.get(mint),
      multiplier,
      price: perShare(num(a.price_usd) || null, multiplier),
      avgBuyUsd: t ? perShare(num(t.average_buy_price_usd), multiplier) : null,
      boughtQty: t ? (multiplier ? num(t.total_buy_token_amount) * multiplier : null) : 0,
      soldQty: t ? (multiplier ? num(t.total_sell_token_amount) * multiplier : null) : 0,
      realizedPnlUsd: t ? num(t.realized_pnl_usd) : 0,
      unrealizedPnlUsd: t && t.unrealized_pnl_usd != null ? num(t.unrealized_pnl_usd) : null,
    }
  })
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
      // A commodity has no company logo: the price data sends one issuer's token logo for it.
      image: r.asset_type === 'commodity' ? null : r.image,
      price: r.tokenized_market_data.current_price,
      change24hPct: r.tokenized_market_data.price_change_percentage_24h,
      volumeUsd: r.tokenized_market_data.total_volume,
      brands: catalog[r.id].brands.slice(0, 3),
    }))
    .sort((a, b) => b.volumeUsd - a.volumeUsd)
    .slice(0, 8)
}
