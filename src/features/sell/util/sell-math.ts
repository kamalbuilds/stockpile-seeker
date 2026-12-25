// Pure sell arithmetic. Raw integer token units throughout; the share multiplier is applied once, for display, in the caller.

export const LOSS_WARN_PCT = 2

// "All" is the exact raw balance read from chain, never a share count turned back into units.
export function rawForPercent(balance: bigint, percent: number): bigint {
  if (!Number.isInteger(percent) || percent < 1 || percent > 100)
    throw new RangeError('percent must be a whole number from 1 to 100')
  return percent === 100 ? balance : (balance * BigInt(percent)) / 100n
}

// Units to sell for a dollar target, from a sample that sold inRaw and returned outMicros. Rounds up so the target is met.
export function rawForDollars(targetMicros: bigint, sample: { inRaw: bigint; outMicros: bigint }): bigint | null {
  if (targetMicros <= 0n || sample.inRaw <= 0n || sample.outMicros <= 0n) return null
  return (targetMicros * sample.inRaw + sample.outMicros - 1n) / sample.outMicros
}

// Percent below the reference value of the shares sold. Positive is a loss. Null when there is no usable reference.
export function lossPct(refPricePerShare: number | null, shares: number | null, outMicros: bigint): number | null {
  if (refPricePerShare === null || shares === null) return null
  if (!(refPricePerShare > 0) || !(shares > 0) || !Number.isFinite(refPricePerShare * shares)) return null
  const worth = refPricePerShare * shares
  return ((worth - Number(outMicros) / 1e6) / worth) * 100
}

// Same gap the engine refuses a buy at. For a sale it only changes how loud the warning is: a sale is never blocked for this.
export const GAP_STRONG_PCT = 5

export type GapLevel = 'unknown' | 'ok' | 'warn' | 'strong'

export function gapLevel(pct: number | null): GapLevel {
  if (pct === null) return 'unknown'
  if (pct > GAP_STRONG_PCT) return 'strong'
  return pct > LOSS_WARN_PCT ? 'warn' : 'ok'
}

// The quickest block rate measured on mainnet, so a window counted with it is never longer than the real one.
const MIN_BLOCK_SECONDS = 0.21

export const windowSeconds = (blocksLeft: number): number =>
  Number.isFinite(blocksLeft) && blocksLeft > 0 ? Math.floor(blocksLeft * MIN_BLOCK_SECONDS) : 0

export interface MintInfo {
  decimals: number
  multiplier: number | null
}

// Reads a jsonParsed mint account. No scaledUiAmountConfig means multiplier 1; a malformed one means null, never 1.
// Null when the account is not a mint: nothing is sold from it.
export function readMint(parsed: unknown, nowSec: number): MintInfo | null {
  const p = parsed as { type?: unknown; info?: { decimals?: unknown; extensions?: unknown } } | null | undefined
  if (p?.type !== 'mint' || typeof p.info?.decimals !== 'number' || !Number.isInteger(p.info.decimals)) return null
  const decimals = p.info.decimals
  const exts = Array.isArray(p.info.extensions) ? (p.info.extensions as { extension?: unknown; state?: unknown }[]) : []
  const ext = exts.find((e) => e?.extension === 'scaledUiAmountConfig')
  if (!ext) return { decimals, multiplier: 1 }
  const s = (ext.state ?? {}) as Record<string, unknown>
  const current = Number(s.multiplier)
  const next = Number(s.newMultiplier)
  const at = Number(s.newMultiplierEffectiveTimestamp)
  if (!(current > 0 && next > 0 && Number.isFinite(current + next + at))) return { decimals, multiplier: null }
  return { decimals, multiplier: nowSec >= at ? next : current }
}

// A route is what is missing when Jupiter says so; anything else that is not a quote is a different problem and must not read as "no route".
const NO_ROUTE_CODES = new Set(['NO_ROUTES_FOUND', 'COULD_NOT_FIND_ANY_ROUTE', 'TOKEN_NOT_TRADABLE'])

export type QuoteVerdict = 'ok' | 'no-route' | 'busy' | 'unavailable' | 'refused'

export function judgeQuote(status: number, body: unknown): QuoteVerdict {
  const b = body as { outAmount?: unknown; errorCode?: unknown } | null | undefined
  if (status === 429) return 'busy'
  if (status >= 200 && status < 300) {
    return typeof b?.outAmount === 'string' && /^\d+$/.test(b.outAmount) && BigInt(b.outAmount) > 0n ? 'ok' : 'no-route'
  }
  if (typeof b?.errorCode === 'string' && NO_ROUTE_CODES.has(b.errorCode)) return 'no-route'
  return status >= 500 || status === 0 ? 'unavailable' : 'refused'
}

// A strictly positive whole number of units, or null.
export function parseUnits(v: unknown): bigint | null {
  return typeof v === 'string' && /^\d+$/.test(v) && BigInt(v) > 0n ? BigInt(v) : null
}

// A sale of this mint still in flight. Same two states as the order engine's pending.
// With an owner, only that wallet's sales count: another wallet on the phone is not locked by it.
export function hasPendingSale(orders: { owner?: string; legs: { mint: string; status: string }[] }[], mint: string, owner?: string): boolean {
  return orders.some((o) => (owner === undefined || o.owner === owner) && o.legs.some((l) => l.mint === mint && (l.status === 'signed' || l.status === 'sent')))
}
