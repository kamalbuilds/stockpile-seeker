import type { LegProgress } from '@/features/basket/util/buy-basket'

// What the button says while a basket is priced leg by leg. null is the moment before the first leg.
export const checkLabel = (at: LegProgress | null, idle: string) => (at ? `Checking ${at.n} of ${at.of}` : idle)

// The line under it: which company, and why it can take some seconds. secondsLeft is set only while Jupiter's limit holds the next price.
export function checkLine(at: LegProgress | null, secondsLeft: number | null): string | null {
  const wait = secondsLeft ? `Jupiter answers a few price checks at a time. The next one goes out in ${secondsLeft} second${secondsLeft === 1 ? '' : 's'}.` : null
  return [at ? `${at.name}: price, cost to sell back, and a test run on Solana.` : null, wait].filter(Boolean).join(' ') || null
}
