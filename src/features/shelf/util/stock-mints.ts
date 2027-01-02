// The mints the wallet route may be told about: those the wallet holds that are on the service's list of stock tokens.
export function heldStocks(balances: Record<string, number> | null, stockMints: readonly string[] | null): string[] {
  if (!balances || !stockMints) return []
  const known = new Set(stockMints)
  return Object.keys(balances).filter((m) => balances[m] > 0 && known.has(m))
}

// What the wallet card reads. The service is told only the held mints that are stock tokens.
export async function readHoldings<P>(
  balances: Record<string, number> | null,
  service: { mints: () => Promise<{ mints: string[] }>; wallet: (held: string[]) => Promise<P> },
  kept: Kept,
) {
  const stocks = await loadStockMints(service.mints, kept)
  return { pnl: await service.wallet(heldStocks(balances, stocks.mints)), bal: balances, listFailed: stocks.failed }
}

// The line under the wallet's address: a list that did not load is said, and is never read as an empty wallet.
export const holdingsNote = (data: { listFailed: boolean } | undefined, held: number): 'list-failed' | 'none' | null =>
  !data ? null : data.listFailed ? 'list-failed' : held === 0 ? 'none' : null

type Kept = { getString: (key: string) => string | undefined; set: (key: string, value: string) => void }

// The list of stock mints, with the last good one kept on the phone: a failed call never hides a stock that was showing.
export async function loadStockMints(fetchList: () => Promise<{ mints: string[] }>, kept: Kept): Promise<{ mints: string[] | null; failed: boolean }> {
  try {
    const { mints } = await fetchList()
    kept.set('mints', JSON.stringify(mints))
    return { failed: false, mints }
  } catch {
    const last = kept.getString('mints')
    return { failed: true, mints: last ? (JSON.parse(last) as string[]) : null }
  }
}
