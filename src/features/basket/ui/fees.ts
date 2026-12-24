// Exact SOL for a lamport count: 5000 lamports is 0.000005 SOL, never rounded to look like zero or one cent.
export const solText = (lamports: number) => `${(lamports / 1e9).toFixed(9).replace(/0+$/, '').replace(/\.$/, '')} SOL`

// The buy and sell steps refuse when fee plus rent rose more than 20% past the review. The screen answers with a new review.
export const feesRose = (e: unknown) => e instanceof Error && /fees and account rent are now higher/i.test(e.message)

// The most fee plus rent may rise over what the person approved before a new review is needed.
export const feesRoseOver = (approved: number, now: number) => now * 5 > approved * 6

export const FEES_NOTE = 'Network fees rose after you looked. Check the new numbers, then approve.'
