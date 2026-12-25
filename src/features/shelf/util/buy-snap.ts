import type { Order } from '../../basket/util/order'
import type { Asset, Issuer } from '../data-access/shelf-api'
import type { Quote } from './buy'

// The company and the issuer token one buy is about. The shelf refreshes every 30 seconds and the best issuer can change between two almost equal prices.
export type Snap = { asset: Asset; issuer: Issuer }

// From review until done or cancelled a state carries the snapshot its quote was made for (see pinned).
export type BuyState =
  | { s: 'idle' }
  | { s: 'quoting'; snap: Snap }
  | { s: 'quoted'; q: Quote; snap: Snap; note?: string }
  | { s: 'signing'; q: Quote; snap: Snap; until?: number }
  | { s: 'confirming'; snap: Snap }
  | { s: 'done'; sig: string; status: string }
  | { s: 'error'; title: string; message: string; again: boolean }

// From review until the buy is done or cancelled a state carries the snapshot its quote was made for, and the screen shows and buys that one.
// Otherwise the screen follows the live shelf, and when a refresh has left no best issuer it keeps the last one while a result is on screen. An idle screen with none shows no buy controls.
export const pinned = (st: { s: string; snap?: Snap }, live: Snap | null, last: Snap | null): Snap | null =>
  st.snap ?? live ?? (st.s === 'idle' ? null : last)

const running = (st: BuyState) => st.s === 'quoting' || st.s === 'signing' || st.s === 'confirming'

// An answer to a quote request counts only while that request is still the one on screen and the wallet it was made for is the wallet connected now.
export const landed = (st: BuyState, quotedFor: string | undefined, connected: string | undefined, next: BuyState): BuyState =>
  st.s === 'quoting' && quotedFor === connected ? next : st

// A second tap while a purchase runs is refused by the engine. That refusal says nothing about the purchase that is running, so it is not shown over it.
export const afterFail = (st: BuyState, e: unknown, next: BuyState): BuyState =>
  /^A purchase is already running/.test(e instanceof Error ? e.message : String(e)) && running(st) ? st : next

type Bought = { l: Order['legs'][number]; o: Order }

// Every saved single buy of any issuer token of this company: the engine locks one token at a time, so the screen has to look at all of them.
export const boughtOf = (orders: readonly Order[], issuers: readonly { mint: string }[]): Bought[] =>
  orders.flatMap((o) => o.legs.filter((l) => issuers.some((i) => i.mint === l.mint)).map((l) => ({ l, o })))

export const lastConfirmed = (list: readonly Bought[], n = 3): Bought[] =>
  list.filter((x) => x.l.status === 'confirmed').sort((a, b) => b.o.createdAt - a.o.createdAt).slice(0, n)
