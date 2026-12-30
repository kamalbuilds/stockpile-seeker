// Token-2022 scaledUiAmountConfig: the share multiplier lives on the mint, read straight from Solana.
// A failed read yields null for that mint. It never falls back to 1, because a wrong 1 prices a 10x token ten times too high.
const TTL_MS = 300_000
const cache = new Map()

// Before newMultiplierEffectiveTimestamp the old multiplier applies, from it on the new one. tSec is unix seconds.
export const multiplierAt = (cfg, tSec) => (cfg ? (tSec >= cfg.effectiveAt ? cfg.next : cfg.current) : null)

export const perShare = (rawPrice, multiplier) => (rawPrice != null && multiplier ? rawPrice / multiplier : null)

// A mint with no scaledUiAmountConfig has multiplier 1. A missing account, a non-mint or a malformed config is null.
// auth is what the mint account itself says about issuer powers, or null when the account does not carry the fields.
export function parseMint(account) {
  const parsed = account?.data?.parsed
  if (parsed?.type !== 'mint' || !Number.isInteger(parsed.info?.decimals)) return null
  const { decimals, extensions = [] } = parsed.info
  const state = (name) => extensions.find((e) => e.extension === name)?.state
  const auth =
    'freezeAuthority' in parsed.info && 'mintAuthority' in parsed.info
      ? {
          freeze: parsed.info.freezeAuthority || null,
          mint: parsed.info.mintAuthority || null,
          pause: state('pausableConfig')?.authority || null,
          delegate: state('permanentDelegate')?.delegate || null,
        }
      : null
  const ext = extensions.find((e) => e.extension === 'scaledUiAmountConfig')
  if (!ext) return { decimals, current: 1, next: 1, effectiveAt: 0, auth }
  const { multiplier, newMultiplier, newMultiplierEffectiveTimestamp } = ext.state || {}
  const current = Number(multiplier)
  const next = Number(newMultiplier)
  const effectiveAt = Number(newMultiplierEffectiveTimestamp)
  if (!(current > 0 && next > 0 && Number.isFinite(current + next + effectiveAt))) return null
  return { decimals, current, next, effectiveAt, auth }
}

async function readBatch(mints) {
  try {
    const res = await fetch(process.env.SOLANA_RPC_URL || 'https://api.mainnet-beta.solana.com', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getMultipleAccounts', params: [mints, { encoding: 'jsonParsed' }] }),
      signal: AbortSignal.timeout(8000),
    })
    const value = res.ok ? (await res.json()).result?.value : null
    if (!Array.isArray(value) || value.length !== mints.length) throw new Error('bad RPC reply')
    return value.map(parseMint)
  } catch {
    return mints.map(() => null)
  }
}

// mint -> { decimals, current, next, effectiveAt, auth } | null, one batched RPC read per 100 uncached mints.
export async function getMintConfigs(mints) {
  const out = new Map()
  const need = []
  for (const m of new Set(mints)) {
    const hit = cache.get(m)
    if (hit && hit.until > Date.now()) out.set(m, hit.cfg)
    else need.push(m)
  }
  const batches = []
  for (let i = 0; i < need.length; i += 100) batches.push(need.slice(i, i + 100))
  const reads = await Promise.all(batches.map(readBatch))
  batches.forEach((batch, b) =>
    batch.forEach((m, k) => {
      const cfg = reads[b][k]
      out.set(m, cfg)
      if (cfg) cache.set(m, { cfg, until: Date.now() + TTL_MS })
    }),
  )
  return out
}

export async function getMultipliers(mints) {
  const now = Date.now() / 1000
  const cfgs = await getMintConfigs(mints)
  return new Map([...cfgs].map(([m, cfg]) => [m, multiplierAt(cfg, now)]))
}
