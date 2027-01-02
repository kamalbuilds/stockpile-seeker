import { usdc } from '@/features/basket/ui/money'

// Exact SOL for a lamport count: 5000 lamports is 0.000005 SOL, never rounded to look like zero or one cent.
export const solText = (lamports: number) => `${(lamports / 1e9).toFixed(9).replace(/0+$/, '').replace(/\.$/, '')} SOL`

export const FEES_NOTE = 'Network fees rose after you looked. Check the new numbers, then approve.'

// A SOL cost in dollars with the SOL amount under it, or in SOL alone when no SOL price came.
export const inDollars = (lamports: number, solUsdMicros: number | null) =>
  solUsdMicros === null ? { sub: null, value: solText(lamports) } : { sub: solText(lamports), value: usdc((lamports * solUsdMicros) / 1e9) }
