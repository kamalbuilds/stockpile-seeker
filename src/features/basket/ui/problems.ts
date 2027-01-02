import { friendlyError } from '../../shell/util/friendly-error'

// again: the same action may work in a moment. requote: ask for a new quote and show it. none: nothing to retry from here.
export type Next = 'again' | 'requote' | 'none'
export interface Problem {
  title: string
  // Null when the engine's own sentence is the best words: the caller runs it through formatError.
  text: string | null
  next: Next
}

const up = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

// The wallet did not answer in time. A wallet that only signs sent nothing, and the engine says so. One that signs and sends may have sent it.
function timeout(m: string): Problem | null {
  if (!/approval time ran out/.test(m)) return null
  if (/Nothing was sent\.$/.test(m))
    return { next: 'none', text: 'The time to approve ran out before your wallet answered. Nothing was sent, so it is safe to try again.', title: 'Nothing was sent' }
  return { next: 'none', text: 'The time to approve ran out before your wallet answered. Your wallet may still have sent it. Check your wallet before buying again.', title: 'Check your wallet' }
}

// A saved leg's error line in plain words. Old saved lines may be raw, so none reaches the screen unfiltered.
export const legWords = (error: string) => timeout(error)?.text ?? friendlyError(error)

// What a refusal from the buy engine means for the person. Matched on the engine's own sentences, which its tests pin.
// someBought: other legs of this order already went through, so a decline buys nothing more.
export function buyProblem(e: unknown, title: string, someBought = false): Problem {
  const m = e instanceof Error ? e.message : String(e)
  if (/^This (quote|review) is out of date|Review (the retry|it) again\.$|^The price moved since you looked/.test(m))
    return { next: 'requote', text: 'Prices move, so a quote only lasts two minutes. A new one is being fetched.', title: 'That quote is out of date' }
  if (/network is behind/i.test(m))
    return { next: 'again', text: 'Solana is a little behind right now. Nothing was checked or signed, and nothing was bought. Try again in a moment.', title: 'The network is behind' }
  if (/^Jupiter is limiting price checks/.test(m))
    return { next: 'again', text: 'Jupiter limits how many prices one connection can check, and yours is at that limit. Nothing was signed and nothing was bought. Wait a minute, then try again.', title: 'Too many price checks' }
  if (/^This swap would fail on chain right now/.test(m))
    return { next: 'again', text: 'Solana says this purchase would fail at the current quote, so it was stopped. Nothing was signed and nothing was bought. Try again for a new quote.', title: 'Not bought, the quote no longer works' }
  if (/^Nothing was signed in your wallet/.test(m) && someBought)
    return { next: 'none', text: 'You did not approve the rest in your wallet, so nothing more was bought.', title: 'Nothing more was bought' }
  if (/^Nothing was signed in your wallet/.test(m))
    return { next: 'none', text: 'You did not approve it in your wallet, so nothing was bought.', title: 'Nothing was bought' }
  const late = timeout(m)
  if (late) return late
  const short = /^(Not enough [^:]+): (.+)$/.exec(m)
  if (short) return { next: 'none', text: up(short[2]) + ' Add some to your wallet, then check again.', title: short[1] }
  if (/^You need .* USDC/.test(m)) return { next: 'none', text: m, title: 'Not enough USDC' }
  if (/^You need .* SOL/.test(m)) return { next: 'none', text: m, title: 'Not enough SOL for fees' }
  return { next: 'none', text: null, title }
}

// True for the one refusal that is answered by quoting again.
export const needsNewQuote = (e: unknown) => buyProblem(e, '').next === 'requote'

// The wallet gave nothing at the first approval.
export const declined = (e: unknown) => buyProblem(e, '').title === 'Nothing was bought'
