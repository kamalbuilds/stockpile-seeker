import type { Asset, Issuer } from '../data-access/shelf-api'

// The company and the issuer token one buy is about. The shelf refreshes every 30 seconds and the best issuer can change between two almost equal prices.
export type Snap = { asset: Asset; issuer: Issuer }

// From review until the buy is done or cancelled a state carries the snapshot its quote was made for, and the screen shows and buys that one. Only an idle screen follows the live shelf.
export const pinned = (st: { s: string; snap?: Snap }, live: Snap): Snap => st.snap ?? live
