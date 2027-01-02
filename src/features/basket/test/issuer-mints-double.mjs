// Test double for shelf/util/issuer-mints.ts: the harness makes up its own companies and mints, so the list the app trusts is made up with them.
// The real list has its own test (shelf/util/known-mint.test.mjs).
import { getBase58Decoder } from '@solana/kit'

const addr = (n) => getBase58Decoder().decode(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? n : i * 7 + n)))
export const ISSUER_MINTS = Object.fromEntries(
  ['nflx', 'aapl', 'tsla', 'msft', 'nvda', 'sp500'].map((id, i) => [id, { xStocks: addr(10 + i), 'Ondo Finance': addr(40 + i) }]),
)
// The tests that move a company to another issuer's token use the mint of another made-up company for it.
ISSUER_MINTS.aapl['Ondo Finance'] = addr(12)
