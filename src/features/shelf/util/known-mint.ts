import { ISSUER_MINTS } from './issuer-mints'

/** Our service named a token this version of the app does not know as that company's. */
export class UnknownMint extends Error {}

// The one check on a purchase that our own service cannot talk its way past: the token is compared with a list that came with the app.
// The mint authority, symbol and metadata of a token prove nothing here. Anyone can make a token and name the real issuer on it.
export function assertKnownMint(company: string, issuer: string | null | undefined, mint: string) {
  const known = Object.hasOwn(ISSUER_MINTS, company) ? ISSUER_MINTS[company] : {}
  if (!issuer || !Object.hasOwn(known, issuer) || known[issuer] !== mint)
    throw new UnknownMint('This version of the app does not know this token as one of ' + (issuer || 'an issuer') + ', so it is not bought.')
}
