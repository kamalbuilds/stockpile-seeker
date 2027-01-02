// Token-2022 scaledUiAmount: shares = raw ui amount * active multiplier, price per share = price per raw token / multiplier.
// A null multiplier means the onchain read failed. It is never treated as 1.

export function validMultiplier(m: number | null | undefined): number | null {
  return typeof m === 'number' && Number.isFinite(m) && m > 0 ? m : null
}

// Base units to the unscaled ui amount (amount / 10^decimals). Apply the multiplier once, with sharesFromRaw.
export function rawUiAmount(amount: string | number | bigint, decimals: number): number {
  return Number(amount) / 10 ** decimals
}

export function sharesFromRaw(rawUi: number, multiplier: number | null | undefined): number | null {
  const m = validMultiplier(multiplier)
  return m === null || !Number.isFinite(rawUi) ? null : rawUi * m
}

// Issuer prices arrive per share already; this only withholds them when the multiplier behind them is unknown.
export function sharePrice(i: { price: number | null; multiplier: number | null }): number | null {
  return validMultiplier(i.multiplier) === null ? null : i.price
}

export function sharePremium(i: {
  price: number | null
  premiumPct: number | null
  multiplier: number | null
}): number | null {
  return sharePrice(i) === null ? null : i.premiumPct
}

// Exchanges quote a stock token either per share or per raw token, and say which nowhere. The two prices agree only
// while one token is one share, so only then is a venue compared.
export const oneTokenIsOneShare = (multiplier: number | null | undefined) => typeof multiplier === 'number' && Math.abs(multiplier - 1) <= 0.001
