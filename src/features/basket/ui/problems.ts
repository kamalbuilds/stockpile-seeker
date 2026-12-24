// again: the same action may work in a moment. requote: ask for a new quote and show it. none: nothing to retry from here.
export type Next = 'again' | 'requote' | 'none'
export interface Problem {
  title: string
  // Null when the engine's own sentence is the best words: the caller runs it through formatError.
  text: string | null
  next: Next
}

const up = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

// What a refusal from the buy engine means for the person. Matched on the engine's own sentences, which its tests pin.
export function buyProblem(e: unknown, title: string): Problem {
  const m = e instanceof Error ? e.message : String(e)
  if (/^This quote is out of date/.test(m))
    return { next: 'requote', text: 'Prices move, so a quote only lasts two minutes. A new one is being fetched.', title: 'That quote is out of date' }
  if (/network is behind/i.test(m))
    return { next: 'again', text: 'Solana is a little behind right now. Nothing was checked or signed, and nothing was bought. Try again in a moment.', title: 'The network is behind' }
  if (/^Nothing was signed in your wallet/.test(m))
    return { next: 'none', text: 'You did not approve it in your wallet, so nothing was bought.', title: 'Nothing was bought' }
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
