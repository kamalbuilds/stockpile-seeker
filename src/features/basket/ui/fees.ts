// Exact SOL for a lamport count: 5000 lamports is 0.000005 SOL, never rounded to look like zero or one cent.
export const solText = (lamports: number) => `${(lamports / 1e9).toFixed(9).replace(/0+$/, '').replace(/\.$/, '')} SOL`

export const FEES_NOTE = 'Network fees rose after you looked. Check the new numbers, then approve.'
