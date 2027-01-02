interface TokenBalance {
  owner?: string
  mint: string
  uiTokenAmount: { amount: string }
}

// The part of a getTransaction answer (json encoding) that says what moved for one wallet.
export interface ReadTx {
  blockTime?: bigint | number | null
  meta: {
    err: unknown
    preBalances: readonly (bigint | number)[]
    postBalances: readonly (bigint | number)[]
    preTokenBalances?: readonly TokenBalance[] | null
    postTokenBalances?: readonly TokenBalance[] | null
  } | null
  transaction: { message: { accountKeys: readonly unknown[] } }
}

// What a transaction did to the wallet, signed: stock and money are net changes in base units (stock rises on a buy, falls on a sale).
// withLamports: the money is SOL, which a swap wraps and unwraps, so the wallet's own lamports count too.
export interface Moved {
  stock: bigint
  money: bigint
  at: number | null
}

export function readMoved(tx: ReadTx, owner: string, stockMint: string, moneyMint: string, withLamports: boolean): Moved | null {
  if (!tx.meta || tx.meta.err !== null) return null
  const held = (rows: readonly TokenBalance[] | null | undefined, mint: string) =>
    (rows ?? []).filter((r) => r.owner === owner && r.mint === mint).reduce((s, r) => s + BigInt(r.uiTokenAmount.amount), 0n)
  const change = (mint: string) => held(tx.meta!.postTokenBalances, mint) - held(tx.meta!.preTokenBalances, mint)
  let money = change(moneyMint)
  if (withLamports) {
    const at = tx.transaction.message.accountKeys.findIndex((k) => String(k) === owner)
    if (at >= 0) money += BigInt(tx.meta.postBalances[at] ?? 0) - BigInt(tx.meta.preBalances[at] ?? 0)
  }
  return { at: tx.blockTime == null ? null : Number(tx.blockTime) * 1000, money, stock: change(stockMint) }
}

const abs = (n: bigint) => (n < 0n ? -n : n)

export function moneyText(raw: bigint, withLamports: boolean): string {
  const n = Number(abs(raw))
  return withLamports ? `${(n / 1e9).toFixed(5)} SOL` : `$${(n / 1e6).toFixed(2)} USDC`
}

// One line a person can compare with their wallet: "Bought 0.5 × share price for $1.00 USDC". Null when the share size is unknown or no shares moved.
export function movedLine(m: Moved, leg: { decimals: number; multiplier: number | null }, withLamports: boolean): string | null {
  if (leg.multiplier === null || !(leg.multiplier > 0) || m.stock === 0n) return null
  const shares = (Number(abs(m.stock)) / 10 ** leg.decimals) * leg.multiplier
  return `${m.stock < 0n ? 'Sold' : 'Bought'} ${shares.toLocaleString('en-US', { maximumFractionDigits: shares < 1 ? 5 : 3 })} × share price for ${moneyText(m.money, withLamports)}`
}
