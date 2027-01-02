import type { OrderLeg } from '@/features/basket/data-access/basket-orders'
import type { Tone } from '@/features/basket/ui/paper'
import { onChain } from '@/features/basket/util/order'

export const LEG_WORD: Record<OrderLeg['status'], { text: string; tone: Tone }> = {
  confirmed: { text: 'BOUGHT', tone: 'good' },
  expired: { text: 'EXPIRED', tone: 'bad' },
  failed: { text: 'FAILED', tone: 'bad' },
  sent: { text: 'CONFIRMING', tone: 'warn' },
  signed: { text: 'SENDING', tone: 'warn' },
}

// Shares a leg bought: raw token amount over its decimals, times the share multiplier. Null when the multiplier is unreadable, never 0.
export function legShares(l: Pick<OrderLeg, 'multiplier' | 'outAmount' | 'decimals'>): number | null {
  if (l.multiplier === null || !l.outAmount) return null
  return (Number(l.outAmount) / 10 ** l.decimals) * l.multiplier
}

// A leg no node has reported (sent or signed, never seen) has no page on any explorer, so a link would open "not found". The engine's onChain decides.
export function solscanUrl(l: Pick<OrderLeg, 'status' | 'signature' | 'seen'>): string | null {
  return onChain(l) ? 'https://solscan.io/tx/' + l.signature : null
}

// A token follows a share's price and is not a share, so an amount is said as so many times that price.
export function sharesText(n: number | null) {
  return n === null ? null : `${n.toLocaleString(undefined, { maximumFractionDigits: n < 1 ? 5 : 3 })} × share price`
}

// The least a swap may pay. Rounded down, so the screen never promises more than the signed bytes do.
export function leastText(n: number) {
  const unit = n < 1 ? 1e5 : 1e3
  return sharesText(Math.floor(n * unit) / unit)
}
