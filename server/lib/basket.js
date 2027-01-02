import { catalog } from './match.js'
import { getIssuers, MIN_LIQUIDITY_USD, solReference } from './asset.js'
import { measure } from './depth.js'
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

// Why one token is not offered, or null. Without a measurement only a deep pool near the reference passes, and the app measures the rest itself.
function refusal(i, m, reference) {
  const gap = (price) => Math.abs(price / reference - 1) * 100
  if (!m) return i.price && i.liquidityUsd >= MIN_LIQUIDITY_USD && gap(i.price) <= MAX_REFERENCE_GAP_PCT ? null : 'Jupiter could not be asked about this token just now, and its pools are small. Try again in a minute'
  if (!m.routable) return 'No Jupiter route for this token right now'
  if (m.impactPct > MAX_IMPACT_PCT) return `Price impact ${m.impactPct.toFixed(2)}% is over ${MAX_IMPACT_PCT}%`
  const away = gap(priceAt(i, m))
  if (!(away <= MAX_REFERENCE_GAP_PCT)) return `Quote is ${away.toFixed(1)}% away from the reference price`
  if (m.roundTripPct === null) return 'No sell quote, so the exit could not be checked'
  return m.roundTripPct > MAX_ROUND_TRIP_PCT ? `Selling back loses ${m.roundTripPct.toFixed(1)}%, over ${MAX_ROUND_TRIP_PCT}%` : null
}
const priceAt = (i, m) => m.size / 1e6 / ((Number(m.out) / 10 ** i.decimals) * i.multiplier)

// The allowed tokens in order of their pools. The first that passes is the leg, and deep ones after it go along for the app to try next. When none passes the leg says why the first did not.
// A measurement that takes too long counts as not known: the answer is for a person who is waiting, and it is there for the next one.
const WAIT_MS = 4_000
async function firstGood(leg, usable, amount, reference) {
  const until = Date.now() + WAIT_MS
  let why = null
  for (const [k, i] of usable.entries()) {
    let timer
    const late = new Promise((r) => (timer = setTimeout(r, Math.max(0, until - Date.now()), null)))
    const m = await Promise.race([measure(i.mint, amount), late])
    clearTimeout(timer)
    const offer = ({ issuer, symbol, mint, decimals, multiplier, price }, seen) => ({ issuer, symbol, mint, decimals, multiplier, price: price ?? reference, priceImpactPct: seen?.impactPct ?? null, roundTripPct: seen?.roundTripPct ?? null })
    const no = refusal(i, m, reference)
    if (no === null) {
      const { symbol, ...first } = offer(i, m)
      const others = usable.slice(k + 1).filter((o) => refusal(o, null, reference) === null).map((o) => offer(o, null))
      return { ...leg, ...first, price: m ? priceAt(i, m) : first.price, buyable: true, ...(others.length && { others }) }
    }
    why ??= { ...leg, ...offer(i, m), symbol: leg.symbol, reason: no }
  }
  return why
}

// The leg names the issuer and mint it would buy, or says why it cannot. Never substitutes silently.
// The app builds and proves the swap itself. This is the second opinion: the same three limits (1% impact, 5% around the reference, 2% way back) on this service's own measurements.
// v1: a version before 0.5.0 leaves those checks to this service alone, with one Jupiter quote per candidate issuer at the leg's own dollar size.
async function quoteLeg(id, amount, allows, v1) {
  const leg = { id, name: catalog[id]?.name ?? null, symbol: catalog[id]?.symbol.toUpperCase() ?? null, image: null, issuer: null, mint: null, decimals: null, multiplier: null, price: null, micros: amount, buyable: false, priceImpactPct: null, roundTripPct: null, reference: null, referenceSource: null, referenceAt: null, reason: null }
  const fail = (reason) => ({ ...leg, reason })
  if (id !== INDEX_ID && !catalog[id].onSolana) return fail('No Solana token for this company')
  let asset
  try {
    asset = await getIssuers(id, v1)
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
    return firstGood(leg, usable, amount, asset.reference)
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
