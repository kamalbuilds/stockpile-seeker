// The mints the wallet route may be told about: those the wallet holds that are on the service's list of stock tokens.
export function heldStocks(balances: Record<string, number> | null, stockMints: readonly string[] | null): string[] {
  if (!balances || !stockMints) return []
  const known = new Set(stockMints)
  return Object.keys(balances).filter((m) => balances[m] > 0 && known.has(m))
}
