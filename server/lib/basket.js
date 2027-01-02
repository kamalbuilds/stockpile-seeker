import { catalog } from './match.js'
import { getIssuers, solReference } from './asset.js'
import { quote, sell } from './jupiter.js'

// CoinGecko RWA id of SPDR S&P 500 ETF Trust. Its Solana tokens come from CoinGecko's own token list, never a hardcoded mint.
export const INDEX_ID = 'spdr-s-p-500-etf-trust'
export const MAX_LEGS = 5
export const MIN_LEG_MICROS = 1_000_000
export const MAX_BASKET_MICROS = 100_000_000
export const MAX_IMPACT_PCT = 1
export const MAX_REFERENCE_GAP_PCT = 5
export const MAX_ROUND_TRIP_PCT = 2

const ID = /^[a-z0-9-]{1,80}$/
const MICROS = /^[1-9][0-9]{0,9}$/

const list = (v) => (v === undefined || v === '' ? [] : typeof v === 'string' ? v.split(',') : null)
const micros = (s) => (typeof s === 'string' && MICROS.test(s) && Number(s) >= MIN_LEG_MICROS && Number(s) <= MAX_BASKET_MICROS ? Number(s) : null)

// Strict: every id a known catalog company, every amount an integer in micro-USDC, at most 5 legs, total within the $100 cap.
export function parseBasket({ ids, micros: amounts, index } = {}) {
  const idList = list(ids)
  const amountList = list(amounts)
  if (!idList || !amountList) return { error: 'ids and micros must be comma separated strings' }
  if (idList.length > MAX_LEGS) return { error: `at most ${MAX_LEGS} legs` }
  if (idList.length !== amountList.length) return { error: 'ids and micros must have the same length' }
  if (new Set(idList).size !== idList.length) return { error: 'ids must be unique' }
  for (const id of idList) {
    if (!ID.test(id) || !Object.hasOwn(catalog, id)) return { error: 'ids must be catalog company ids' }
  }
  const legMicros = amountList.map(micros)
  if (legMicros.includes(null)) {
    return { error: `micros must be integers from ${MIN_LEG_MICROS} to ${MAX_BASKET_MICROS} (1 to 100 USDC)` }
  }
  let indexMicros = null
  if (index !== undefined) {
    indexMicros = micros(index)
    if (indexMicros === null) return { error: 'index must be an integer micro-USDC amount from 1 to 100 USDC' }
  }
  if (!idList.length && indexMicros === null) return { error: 'ids and micros, or index, are required' }
  const total = legMicros.reduce((s, m) => s + m, indexMicros ?? 0)
  if (total > MAX_BASKET_MICROS) return { error: 'basket total is over 100 USDC' }
  return { ids: idList, micros: legMicros, index: indexMicros }
}

// The leg names the issuer and mint it would buy, or says why it cannot. Never substitutes silently.
// The app builds the swap itself and holds it to 1% impact, 5% around the reference and a 2% way back, so for it this service only picks the token: the allowed issuer with the deepest pools.
// v1: a version before 0.5.0 leaves those three checks to this service, with one Jupiter quote per candidate issuer at the leg's own dollar size.
async function quoteLeg(id, amount, allows, v1) {
  const leg = { id, name: catalog[id]?.name ?? null, symbol: catalog[id]?.symbol.toUpperCase() ?? null, image: null, issuer: null, mint: null, decimals: null, multiplier: null, price: null, micros: amount, buyable: false, priceImpactPct: null, roundTripPct: null, reference: null, referenceSource: null, referenceAt: null, reason: null }
  const fail = (reason) => ({ ...leg, reason })
  if (id !== INDEX_ID && !catalog[id].onSolana) return fail('No Solana token for this company')
  let asset
  try {
    asset = await getIssuers(id)
  } catch (e) {
    return fail(`Market data unavailable: ${e.message}`)
  }
  leg.name = asset.d.name
  leg.symbol = asset.d.symbol?.toUpperCase() ?? leg.symbol
  leg.image = asset.d.image?.large || asset.d.image?.small || null
  // The price the app checks the swap against: CoinGecko's per-share price with its time, or null. Never derived from a Jupiter quote.
  if (asset.reference) Object.assign(leg, { reference: asset.reference, referenceSource: 'coingecko', referenceAt: asset.referenceAt })
  const allowed = asset.issuers.filter((i) => allows(i.issuer))
  if (asset.issuers.length && !allowed.length) return fail('No token of this company can be bought where you are')
  const usable = allowed.filter((i) => i.multiplier != null && i.decimals != null).slice(0, 3)
  if (!usable.length) {
    return fail(
      asset.issuers.length ? 'Share multiplier could not be read, so no price is shown' : 'No Solana token for this company',
    )
  }
  if (!v1) {
    if (!asset.reference) return fail('No reference price to check this purchase against')
    const [{ issuer, mint, decimals, multiplier, price }] = usable
    return { ...leg, issuer, mint, decimals, multiplier, price: price ?? asset.reference, buyable: true }
  }
  const quoted = await Promise.all(
    usable.map(async (i) => {
      const q = await quote(i.mint, amount)
      const shares = q.routable ? (Number(q.outAmount) / 10 ** i.decimals) * i.multiplier : 0
      const price = shares > 0 ? amount / 1e6 / shares : null
      // A quote far from CoinGecko's all-issuer price is a stale or manipulated pool, even at low impact.
      const gapPct = price && asset.reference ? Math.abs(price / asset.reference - 1) * 100 : null
      const onPrice = gapPct !== null && gapPct <= MAX_REFERENCE_GAP_PCT
      return { i, q, shares, price, gapPct, buyable: price !== null && onPrice && q.priceImpactPct != null && q.priceImpactPct <= MAX_IMPACT_PCT }
    }),
  )
  const pool = quoted.some((x) => x.buyable) ? quoted.filter((x) => x.buyable) : quoted.filter((x) => x.q.routable)
  if (!pool.length) return fail('No Jupiter route at this size')
  const pick = pool.reduce((a, b) => (b.shares > a.shares ? b : a))
  // Selling the shares just bought back to USDC: the exit has to exist and cost under 2% in total, only checked for the picked issuer.
  let roundTripPct = null
  let exit = null
  if (pick.buyable) {
    const back = await sell(pick.i.mint, pick.q.outAmount)
    if (!back.routable) exit = 'No sell quote, so the exit could not be checked'
    else {
      roundTripPct = ((amount - Number(back.outAmount)) / amount) * 100
      if (roundTripPct > MAX_ROUND_TRIP_PCT) exit = `Selling back loses ${roundTripPct.toFixed(1)}%, over ${MAX_ROUND_TRIP_PCT}%`
    }
  }
  return {
    ...leg,
    issuer: pick.i.issuer,
    mint: pick.i.mint,
    decimals: pick.i.decimals,
    multiplier: pick.i.multiplier,
    price: pick.price ?? pick.i.price,
    buyable: pick.buyable && exit === null,
    priceImpactPct: pick.q.priceImpactPct,
    roundTripPct,
    reason: pick.buyable
      ? exit
      : pick.q.priceImpactPct == null
        ? 'Price impact could not be read'
        : pick.q.priceImpactPct > MAX_IMPACT_PCT
          ? `Price impact ${pick.q.priceImpactPct.toFixed(2)}% is over ${MAX_IMPACT_PCT}%`
          : pick.gapPct === null
            ? 'No reference price to check this quote against'
            : `Quote is ${pick.gapPct.toFixed(1)}% away from the reference price`,
  }
}

export async function getBasket({ ids, micros: amounts, index }, allows, v1 = false) {
  const [legs, idx, sol] = await Promise.all([
    Promise.all(ids.map((id, k) => quoteLeg(id, amounts[k], allows, v1))),
    index === null ? null : quoteLeg(INDEX_ID, index, allows, v1),
    v1 ? null : solReference(),
  ])
  return { legs, ...(idx && { index: idx }), ...(!v1 && { solReference: sol }) }
}
