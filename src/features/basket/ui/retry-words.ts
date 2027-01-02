// A retry leg the engine marks mintChanged buys another issuer's token of the company than the first try did. It has its own price and multiplier, so the review says so plainly.
export type RetryToken = { name: string; symbol: string; issuer?: string; mintChanged?: boolean }

export const tokenChange = (l: RetryToken): string | null =>
  l.mintChanged ? `buys ${l.symbol}${l.issuer ? ` from ${l.issuer}` : ''}, a different token of this company than the first try` : null

export function tokenChangeNotice<T extends RetryToken>(legs: readonly T[], nameOf: (l: T) => string): { title: string; body: string } | null {
  const changed = legs.filter((l) => l.mintChanged)
  if (changed.length === 0) return null
  return {
    body: `${changed.map(nameOf).join(', ')}: this retry buys a different token of the same company than the first try. It has its own price and price multiplier, so check the numbers above before you approve.`,
    title: 'A different token of the same company',
  }
}
