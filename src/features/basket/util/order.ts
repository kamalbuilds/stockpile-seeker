export type LegStatus = 'signed' | 'sent' | 'confirmed' | 'failed' | 'expired'

export type Tried = Pick<OrderLeg, 'signature' | 'mint' | 'symbol' | 'decimals' | 'multiplier' | 'outAmount'>
const triedAs = (l: OrderLeg, signature: string): Tried => ({ signature, mint: l.mint, symbol: l.symbol, decimals: l.decimals, multiplier: l.multiplier, outAmount: l.outAmount })

export interface OrderLeg {
  assetId: string
  name: string
  symbol: string
  mint: string
  decimals: number
  multiplier: number | null
  micros: number
  outAmount: string
  signature: string
  lastValidBlockHeight: number
  tx: string
  status: LegStatus
  misses: number
  // When the last counted miss was read. Two misses must be EXPIRY_GAP_MS apart, so one stale moment is never two.
  missedAt?: number
  // When this attempt was opened. A leg with no signature may be released only RELEASE_AFTER_MS later.
  startedAt?: number
  // What this leg spends, and the chain slot when the attempt began: the wallet's history is searched back to that slot and a purchase must move this input.
  inMint?: string
  inAmount?: string
  startSlot?: number
  // Set on a sale. A sale is matched in the wallet's history only by a sale: the token leaves and the USDC arrives.
  side?: 'sell'
  // The network fee and account rent the person approved for this leg: a retry is held to them.
  feeLamports?: number
  rentLamports?: number
  // Transactions in the wallet that may be this leg's purchase (more than one, or one that could not be read). The leg holds its company until the person picks one or says none of them.
  candidates?: string[]
  // Transactions the person said are not this leg's purchase: never offered or adopted for it again.
  declined?: string[]
  // The person confirmed that nothing of this leg's earlier try reached their wallet: the record stays, so a late landing is still found.
  released?: boolean
  // True once a node has reported a status for this signature. A leg that expired without it has no page on any explorer: screens show the link only when onChain(leg) is true.
  seen?: boolean
  // The wallet sent this transaction and may have replaced its blockhash, so the saved expiry proves nothing and the leg never expires by itself.
  walletSent?: boolean
  // A wallet that sends for itself ever had an earlier try of this leg: its tries can land late, so the leg keeps its token for good.
  handed?: boolean
  // The tokens this leg bought before a retry moved it to another issuer's token of the company. The earlier tries are in prevSignatures.
  prevMints?: string[]
  // What each earlier try was a try of, when a retry moved the leg to another token: a try that lands late is named and valued as the token it bought. Saved orders without it hold every try on the leg's own token.
  prevTries?: Tried[]
  // The network's own code when the purchase was rejected on chain; `error` holds the sentence.
  rejection?: string
  attempt: number
  prevSignatures: string[]
  error: string | null
  updatedAt: number
}

export interface Order {
  id: string
  week: string
  owner: string
  createdAt: number
  legs: OrderLeg[]
}

export interface Observation {
  status: { err: unknown; confirmation: 'processed' | 'confirmed' | 'finalized' } | null
  // The block height at confirmed commitment.
  blockHeight: number
  // True only when the status was read with a search of transaction history by a node that had reached the slot we last saw, and that still keeps the slots since the attempt began. A null status without it proves nothing.
  searched?: boolean
}

// found: transactions that match the leg. unreadable: listed transactions that could not be read (a newer version, or no answer for one): the person decides about those.
export interface History {
  found: string[]
  unreadable: string[]
}

export interface OrderStore {
  all(): Order[]
  save(order: Order): void
  // True when the saved record could not be read. Nothing new is bought while it is: an empty list would open the week again.
  damaged?(): boolean
  // Only for an order that holds nothing but legs that were never sent to the wallet.
  remove?(orderId: string): void
}

export const DAMAGED = 'Your saved purchases could not be read, so nothing new can be bought. Check your wallet for what was bought.'
export function assertReadable(store: OrderStore) {
  if (store.damaged?.()) throw new OrderError(DAMAGED)
}

// observe must read the block height BEFORE the signature status, so a landing between the two reads can never look like an expiry.
export interface Chain {
  send(txBase64: string): Promise<unknown>
  // since: the slot the attempt began at. A node that has dropped the slots since then answers with searched false.
  observe(signature: string, since?: number): Promise<Observation>
  // The owner's confirmed transactions that bought or sold this leg (same mint, same amount). Throws when any read fails: a partial read must never look like "nothing found".
  history(owner: string, leg: OrderLeg): Promise<History>
}

export interface Clock {
  now(): number
  sleep(ms: number): Promise<void>
}

export interface SettleOptions {
  timeoutMs?: number
  intervalMs?: number
  clock?: Clock
}

export class OrderError extends Error {}

// Clean reads that find no signature past lastValidBlockHeight before a leg counts as expired, and the least time between two of them.
export const EXPIRY_MISSES = 2
export const EXPIRY_GAP_MS = 15_000
// A leg with no signature stays locked at least this long, whatever the chain shows.
export const RELEASE_AFTER_MS = 10 * 60_000
export const UNREADABLE = 'Could not check the network. Try again.'

const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }

// Every store whose orders may hold a signature. A transaction already given to one order is never given to another.
const tracked = new Set<OrderStore>()
export const trackStore = (store: OrderStore) => void tracked.add(store)

export const isPending = (l: OrderLeg) => l.status === 'signed' || l.status === 'sent'
export const canRetry = (l: OrderLeg) => l.status === 'failed' || l.status === 'expired'
// A retry may move a leg to today's token of its company only when no earlier try of it can still land: the chain rejected it, its time ran out for a wallet that only signs, or the wallet never signed anything (the person declined it or it timed out unanswered). A try a wallet sent itself, one nobody can place, or one the person released could still land late.
export const TOKEN_MOVED = "The best price is now on a different token of this company, so it is not retried here. Try again later, or buy it from the company's page."
export const mintMayChange = (l: OrderLeg) =>
  !l.walletSent &&
  !l.handed &&
  !l.released &&
  !l.declined?.length &&
  !l.candidates?.length &&
  (l.signature ? (l.status === 'failed' ? l.seen === true : l.status === 'expired') : l.status === 'failed')
// Still open: being confirmed, or waiting for the person to choose among possible matches.
export const inFlight = (l: OrderLeg) => isPending(l) || !!l.candidates?.length
const holds = (l: OrderLeg) => inFlight(l) || l.status === 'confirmed'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

// kit returns every integer of a signature status as a BigInt, which JSON.stringify refuses.
export function encodeErr(err: unknown): string {
  try {
    return JSON.stringify(err, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) ?? String(err)
  } catch {
    return String(err)
  }
}

// A wallet's week is its own: another wallet on the same phone neither locks nor is locked.
export function lockedAssets(orders: Order[], week: string, owner: string): Set<string> {
  const out = new Set<string>()
  for (const o of orders) if (o.week === week && o.owner === owner) for (const l of o.legs) if (holds(l)) out.add(l.assetId)
  return out
}

// The confirmed legs of the newest order that bought anything: what "same as last time" repeats.
// With an owner, only that wallet's orders count: "same as last time" never repeats another wallet's basket.
export function lastBasket(orders: Order[], owner?: string): { assetId: string; micros: number }[] {
  const bought = orders
    .filter((o) => (owner === undefined || o.owner === owner) && o.legs.some((l) => l.status === 'confirmed'))
    .sort((a, b) => b.createdAt - a.createdAt)[0]
  return bought
    ? bought.legs.filter((l) => l.status === 'confirmed').map((l) => ({ assetId: l.assetId, micros: l.micros }))
    : []
}

export const onChain = (l: Pick<OrderLeg, 'signature' | 'status' | 'seen'>) => !!l.signature && (l.status === 'confirmed' || l.seen === true)

export function judge(leg: OrderLeg, obs: Observation, now: number): OrderLeg {
  if (leg.status === 'confirmed' || leg.status === 'failed') return leg
  const st = obs.status
  if (st) {
    if (st.confirmation === 'confirmed' || st.confirmation === 'finalized') {
      if (st.err != null)
        return {
          ...leg,
          status: 'failed',
          misses: 0,
          error: leg.side === 'sell'
            ? 'The network rejected this sale. Nothing was sold, only the network fee was paid.'
            : 'The network rejected this purchase. No stock was bought, only the network fee was paid.',
          rejection: encodeErr(st.err).slice(0, 120),
          seen: true,
          updatedAt: now,
        }
      return { ...leg, status: 'confirmed', misses: 0, error: null, seen: true, updatedAt: now }
    }
    return { ...leg, status: 'sent', misses: 0, seen: true, updatedAt: now }
  }
  if (!leg.walletSent && obs.searched && obs.blockHeight > leg.lastValidBlockHeight) {
    // A phone clock set back makes the gap negative: that is not "too soon", so it never hides a miss.
    const gap = now - (leg.missedAt ?? 0)
    if (leg.misses > 0 && gap >= 0 && gap < EXPIRY_GAP_MS) return leg
    const misses = leg.misses + 1
    return { ...leg, misses, missedAt: now, status: misses >= EXPIRY_MISSES ? 'expired' : leg.status, updatedAt: now }
  }
  return leg.misses ? { ...leg, misses: 0, updatedAt: now } : leg
}

// A wallet that only signs and sends gives no signature until after it has sent: that leg is saved first as an intent, sent and unsigned, and holds its company until adoptSignatures.
export const isIntent = (l: OrderLeg) => l.status === 'sent' && l.signature === ''

// A leg enters an order signed, as an intent, as a skipped leg that keeps its reason, or as a signed leg that passed its limit before it could be sent.
function checkFresh(l: OrderLeg) {
  const skipped = l.status === 'failed' && !l.signature && !l.tx && !!l.error
  const live = (l.status === 'signed' && !!l.signature) || isIntent(l) || (l.status === 'expired' && !!l.signature)
  const bad = skipped
    ? !l.assetId || !Number.isInteger(l.micros) || l.micros < 0
    : !live ||
      !l.assetId ||
      !l.mint ||
      !l.tx ||
      !Number.isInteger(l.micros) ||
      l.micros <= 0 ||
      !Number.isInteger(l.lastValidBlockHeight) ||
      l.lastValidBlockHeight <= 0
  if (bad) throw new OrderError('Leg is not a signed, intent or skipped leg with its transaction and expiry')
}

function checkLocks(orders: Order[], week: string, owner: string, legs: OrderLeg[]) {
  const locked = lockedAssets(orders, week, owner)
  const seen = new Set<string>()
  for (const l of legs) {
    if (seen.has(l.assetId)) throw new OrderError('Two legs for the same company')
    seen.add(l.assetId)
    if (locked.has(l.assetId)) throw new OrderError(l.name + ' is already bought or in progress this week')
  }
}

// The signed legs are written before anything is sent, so a kill after this call can only resend the same signature.
export function startOrder(store: OrderStore, order: Order): Order {
  const all = store.all()
  if (all.some((o) => o.id === order.id)) throw new OrderError('Order already exists')
  if (!order.legs.length) throw new OrderError('Order has no legs')
  for (const l of order.legs) checkFresh(l)
  checkLocks(all, order.week, order.owner, order.legs)
  store.save(order)
  return order
}

// More legs for an order that already exists: the legs of a later approval are saved as soon as the wallet signs them.
export function addLegs(store: OrderStore, orderId: string, legs: OrderLeg[]): Order {
  const all = store.all()
  const order = all.find((o) => o.id === orderId)
  if (!order) throw new OrderError('Order not found')
  if (!legs.length) return order
  for (const l of legs) checkFresh(l)
  checkLocks(all, order.week, order.owner, legs)
  const next = { ...order, legs: [...order.legs, ...legs] }
  store.save(next)
  return next
}

// A leg saved before its approval opened ("not sent to your wallet yet") gives way to its signed leg, or to the reason it stopped.
export function fillLegs(store: OrderStore, orderId: string, legs: OrderLeg[]): Order {
  const all = store.all()
  const order = all.find((o) => o.id === orderId)
  if (!order) throw new OrderError('Order not found')
  const next = order.legs.slice()
  for (const l of legs) {
    checkFresh(l)
    const i = next.findIndex((x) => x.assetId === l.assetId)
    if (i < 0 || !neverSent(next[i])) throw new OrderError('No unsent leg for this company in the order')
    next[i] = l
  }
  checkLocks(all, order.week, order.owner, legs)
  const saved = { ...order, legs: next }
  store.save(saved)
  return saved
}

const neverSent = (l: OrderLeg) => l.status === 'failed' && !l.signature && !l.tx

// The wallet gave nothing at the first approval: the order that only held unsent legs goes, so the same basket can be bought again.
export function dropOrder(store: OrderStore, orderId: string) {
  const order = store.all().find((o) => o.id === orderId)
  if (!order) return
  // A wallet-sent leg stores the unsigned transaction, which can never land, so it counts as unsent while it has no signature.
  const unsent = (l: OrderLeg) => l.status === 'failed' && !l.signature && !l.prevSignatures.length && !l.released && (!l.tx || !!l.walletSent)
  if (!order.legs.every(unsent)) throw new OrderError('An order with a signed or sent leg cannot be removed')
  if (!store.remove) throw new OrderError('This record cannot remove an order')
  store.remove(orderId)
}

function patchLeg(
  store: OrderStore,
  orderId: string,
  assetId: string,
  signature: string,
  fn: (l: OrderLeg) => OrderLeg,
): OrderLeg | null {
  const order = store.all().find((o) => o.id === orderId)
  const i = order ? order.legs.findIndex((l) => l.assetId === assetId && l.signature === signature) : -1
  if (!order || i < 0) return null
  const next = fn(order.legs[i])
  if (next === order.legs[i]) return next
  const legs = order.legs.slice()
  legs[i] = next
  store.save({ ...order, legs })
  return next
}

const find = (store: OrderStore, id: string) => store.all().find((o) => o.id === id)

// A send error never fails a leg: only the chain can end one. The signed transaction stays valid until its expiry.
async function push(store: OrderStore, chain: Chain, orderId: string, legs: OrderLeg[], clock: Clock) {
  await Promise.all(
    legs.map(async (leg) => {
      try {
        if (!leg.tx || leg.walletSent) return
        await chain.send(leg.tx)
        patchLeg(store, orderId, leg.assetId, leg.signature, (l) =>
          l.status === 'signed' ? { ...l, status: 'sent', error: null, updatedAt: clock.now() } : l,
        )
      } catch (e) {
        patchLeg(store, orderId, leg.assetId, leg.signature, (l) =>
          isPending(l) ? { ...l, error: message(e), updatedAt: clock.now() } : l,
        )
      }
    }),
  )
}

export async function broadcast(store: OrderStore, chain: Chain, orderId: string, clock: Clock = realClock) {
  const order = find(store, orderId)
  if (order)
    await push(
      store,
      chain,
      orderId,
      order.legs.filter((l) => l.status === 'signed'),
      clock,
    )
}

// Returns what the chain said, or null when the read failed: a failed read is never evidence of anything.
async function observeLeg(
  store: OrderStore,
  chain: Chain,
  orderId: string,
  leg: OrderLeg,
  clock: Clock,
): Promise<Observation | null> {
  try {
    const obs = await chain.observe(leg.signature, leg.startSlot)
    patchLeg(store, orderId, leg.assetId, leg.signature, (l) => judge(l, obs, clock.now()))
    return obs
  } catch (e) {
    try {
      patchLeg(store, orderId, leg.assetId, leg.signature, (l) =>
        l.status === 'confirmed' || l.status === 'failed' ? l : { ...l, error: message(e), updatedAt: clock.now() },
      )
    } catch {
      // The record cannot be written: the leg keeps its last saved state, which is never a final one.
    }
    return null
  }
}

// A signed leg whose time ran out while the wallet was open is recorded expired and never sent.
export function expireLate(store: OrderStore, orderId: string, height: number, clock: Clock = realClock) {
  for (const l of find(store, orderId)?.legs ?? [])
    if (l.status === 'signed' && !l.walletSent && height > l.lastValidBlockHeight)
      patchLeg(store, orderId, l.assetId, l.signature, (x) => ({
        ...x,
        status: 'expired',
        error: 'Not sent: its time ran out before it was signed',
        updatedAt: clock.now(),
      }))
}

const polling = new WeakMap<OrderStore, Map<string, Promise<Order | undefined>>>()

// One poll loop per order: a second caller joins the running one, so two loops can never read the same stale moment twice.
// On timeout the legs stay pending. Never failed: a slow signature may still land.
export function settle(
  store: OrderStore,
  chain: Chain,
  orderId: string,
  opts: SettleOptions = {},
): Promise<Order | undefined> {
  let running = polling.get(store)
  if (!running) polling.set(store, (running = new Map()))
  const joined = running.get(orderId)
  if (joined) return joined
  const loop = poll(store, chain, orderId, opts).finally(() => running.delete(orderId))
  running.set(orderId, loop)
  return loop
}

async function poll(store: OrderStore, chain: Chain, orderId: string, opts: SettleOptions) {
  const { timeoutMs = 90_000, intervalMs = 1500, clock = realClock } = opts
  const start = clock.now()
  const watched = () => find(store, orderId)?.legs.filter((l) => isPending(l) && l.signature) ?? []
  for (let round = 1; ; round++) {
    const pending = watched()
    if (!pending.length) break
    await Promise.all(pending.map((l) => observeLeg(store, chain, orderId, l, clock)))
    if (round % 5 === 0) await push(store, chain, orderId, watched(), clock)
    if (clock.now() - start >= timeoutMs) break
    await clock.sleep(intervalMs)
  }
  return find(store, orderId)
}

// After an app kill: resend what was signed but maybe never sent, look once more at expired legs, then poll.
export async function resume(store: OrderStore, chain: Chain, opts: SettleOptions = {}) {
  const clock = opts.clock ?? realClock
  const open = store
    .all()
    .filter((o) => o.legs.some((l) => (isPending(l) && l.signature) || l.status === 'expired' || isIntent(l)))
  await Promise.all(
    open.map(async (o) => {
      await broadcast(store, chain, o.id, clock)
      await Promise.all(
        o.legs.filter(isIntent).map((l) => resolveUnknown(store, chain, o.id, l.assetId, false, clock).catch(() => undefined)),
      )
      await Promise.all(
        o.legs.filter((l) => l.status === 'expired').map((l) => observeLeg(store, chain, o.id, l, clock)),
      )
      await settle(store, chain, o.id, opts)
    }),
  )
  // A replaced signature is read again on every open for a week, so an old attempt that landed late is found.
  await Promise.all(
    store
      .all()
      .filter((o) => clock.now() - o.createdAt < REREAD_MAX_AGE_MS)
      .map(async (o) => {
        for (const l of o.legs.filter((x) => x.prevSignatures.length || (canRetry(x) && reachedWallet(x))))
          await recover(store, chain, o.id, l, clock).catch(() => undefined)
    }),
  )
}

// A leg that left the app (signed, sent or handed to the wallet) may have a purchase on chain whatever the record says.
export const reachedWallet = (l: OrderLeg) => !!(l.signature || l.tx || l.prevSignatures.length)
const REREAD_MAX_AGE_MS = 7 * 86_400_000

// A transaction already given to a leg, or offered to another leg as a possible match, is never offered again. The asking leg's own offers stay open to it. "None of these" binds only the leg that said it: the same transaction may be another leg's purchase.
const knownSignatures = (store: OrderStore, own?: { orderId: string; assetId: string }) =>
  new Set(
    [store, ...tracked].flatMap((s) =>
      s.all().flatMap((o) =>
        o.legs.flatMap((l) => {
          const mine = !!own && o.id === own.orderId && l.assetId === own.assetId
          return [l.signature, ...l.prevSignatures, ...(mine ? (l.declined ?? []) : (l.candidates ?? []))]
        }),
      ),
    ),
  )

// One transaction is one purchase: another leg that already holds it as its own signature keeps it.
const heldElsewhere = (store: OrderStore, own: { orderId: string; assetId: string }, signature: string) =>
  [store, ...tracked].some((s) =>
    s.all().some((o) =>
      o.legs.some((l) => !(o.id === own.orderId && l.assetId === own.assetId) && (l.signature === signature || l.prevSignatures.includes(signature))),
    ),
  )

const MATCHES = 'Your wallet shows a transaction that may be this purchase. Choose it, or say none of them.'

// What the wallet's history showed that no leg has yet: one clean match is the leg's own, anything more (or anything that could not be read) is the person's to decide.
// A transaction another leg's person called "not mine" is never a clean match, whatever else the history shows: it is offered, not adopted.
const declinedElsewhere = (store: OrderStore, own: { orderId: string; assetId: string }, signature: string) =>
  [store, ...tracked].some((s) =>
    s.all().some((o) => o.legs.some((l) => !(o.id === own.orderId && l.assetId === own.assetId) && l.declined?.includes(signature))),
  )

const unclaimed = (store: OrderStore, own: { orderId: string; assetId: string }, seen: History) => {
  const known = knownSignatures(store, own)
  const fresh = (xs: string[]) => [...new Set(xs)].filter((s) => s && !known.has(s))
  const hits = fresh(seen.found)
  const unreadable = fresh(seen.unreadable)
  return { hits, candidates: [...hits, ...unreadable], clear: hits.length === 1 && !unreadable.length && !declinedElsewhere(store, own, hits[0]) }
}

// Reads every signature ever recorded for the leg, then (for a leg the wallet sent) the wallet's history since the attempt began. A purchase found is adopted as the leg's own. Several possible matches, or one that could not be read, are kept on the leg for the person. A signature the node cannot answer for, or an unreadable history, throws: it is never "nothing found".
// A leg whose signature the app holds is judged by its signatures alone: history shows what the wallet sent, and says nothing about a transaction the app signed.
async function recover(store: OrderStore, chain: Chain, orderId: string, leg: OrderLeg, clock: Clock): Promise<void> {
  const order = find(store, orderId)
  if (!order) return
  const mine = [leg.signature, ...leg.prevSignatures].filter(Boolean)
  const landed: { signature: string; confirmed: boolean }[] = []
  let seen: History = { found: [], unreadable: [] }
  try {
    for (const signature of mine) {
      const obs = await chain.observe(signature, leg.startSlot)
      if (obs.status) {
        if (obs.status.err == null) landed.push({ signature, confirmed: obs.status.confirmation !== 'processed' })
      } else if (!obs.searched) throw new OrderError(UNREADABLE)
    }
    if (leg.status !== 'confirmed' && !landed.length && leg.walletSent) seen = await chain.history(order.owner, leg)
  } catch {
    throw new OrderError(UNREADABLE)
  }
  const { hits, candidates, clear } = unclaimed(store, { orderId, assetId: leg.assetId }, seen)
  if (leg.status === 'confirmed') {
    const others = landed.filter((l) => l.signature !== leg.signature).map((l) => l.signature)
    if (others.length) patchLeg(store, orderId, leg.assetId, leg.signature, (l) => ({ ...l, error: alsoLanded(l, others) }))
    return
  }
  if (!landed.length && candidates.length && !clear) {
    patchLeg(store, orderId, leg.assetId, leg.signature, (l) =>
      l.candidates?.join() === candidates.join() ? l : { ...l, candidates, error: MATCHES, updatedAt: clock.now() },
    )
    return
  }
  const found = landed[0]?.signature ?? hits[0]
  if (!found) return
  patchLeg(store, orderId, leg.assetId, leg.signature, (l) => {
    // A late landing of an earlier try is the purchase: the leg becomes the token it bought, and the try it was on becomes an earlier one.
    const bought = l.prevTries?.find((t) => t.signature === found)
    const next: OrderLeg = {
      ...l,
      ...bought,
      signature: found,
      prevSignatures: [...new Set([...l.prevSignatures, l.signature].filter((s) => s && s !== found))],
      prevTries: bought && [...l.prevTries!.filter((t) => t !== bought), ...(l.signature ? [triedAs(l, l.signature)] : [])],
      prevMints: bought && [...new Set([...(l.prevMints ?? []), l.mint])].filter((m) => m !== bought.mint),
      candidates: undefined,
      status: landed[0]?.confirmed ? 'confirmed' : 'sent',
      tx: landed[0] ? l.tx : '',
      walletSent: l.walletSent || !landed[0],
      misses: 0,
      error: null,
      updatedAt: clock.now(),
    }
    const others = landed.slice(1).map((x) => x.signature)
    return others.length ? { ...next, error: alsoLanded(next, others) } : next
  })
}

// Another try of the same purchase landed as well: the person is told, and told which token it was when that is not the one on the receipt.
const alsoLanded = (leg: OrderLeg, signatures: string[]) => {
  const symbols = [...new Set(signatures.map((s) => leg.prevTries?.find((t) => t.signature === s)).filter((t) => t && t.mint !== leg.mint).map((t) => t!.symbol))]
  return 'An earlier attempt of this purchase also landed' + (symbols.length ? ' (' + symbols.join(', ') + ')' : '') + '. Check your wallet.'
}

// The person chose one of the possible matches: it becomes the leg's own and the chain says how it ended.
export function pickMatch(store: OrderStore, orderId: string, assetId: string, signature: string, clock: Clock = realClock) {
  const leg = find(store, orderId)?.legs.find((l) => l.assetId === assetId)
  if (!leg?.candidates?.includes(signature)) throw new OrderError('That is not one of the possible matches')
  if (heldElsewhere(store, { orderId, assetId }, signature)) throw new OrderError('Another purchase already has that transaction')
  patchLeg(store, orderId, assetId, leg.signature, (l) => ({
    ...l,
    signature,
    prevSignatures: [...new Set([...l.prevSignatures, l.signature].filter((s) => s && s !== signature))],
    candidates: undefined,
    status: 'sent',
    tx: '',
    walletSent: true,
    misses: 0,
    error: null,
    updatedAt: clock.now(),
  }))
}

// The person said none of the possible matches is theirs: they are remembered as someone else's, so they are never offered again.
export function declineMatches(store: OrderStore, orderId: string, assetId: string, clock: Clock = realClock) {
  const leg = find(store, orderId)?.legs.find((l) => l.assetId === assetId)
  if (!leg?.candidates?.length) throw new OrderError('No possible matches to decline')
  patchLeg(store, orderId, assetId, leg.signature, (l) => ({
    ...l,
    declined: [...(l.declined ?? []), ...(l.candidates ?? [])],
    candidates: undefined,
    error: null,
    updatedAt: clock.now(),
  }))
}

// Before another buy of one stock by one wallet: every attempt of it that was left open or expired is read again, so one that landed late is found first.
// True when such an attempt turned out to have been bought.
export async function recoverMint(store: OrderStore, chain: Chain, owner: string, mint: string, clock: Clock = realClock): Promise<boolean> {
  let bought = false
  for (const o of store.all().filter((x) => x.owner === owner))
    for (const l of o.legs.filter((x) => x.mint === mint && canRetry(x) && reachedWallet(x))) {
      await recover(store, chain, o.id, l, clock)
      const now = find(store, o.id)?.legs.find((x) => x.assetId === l.assetId)
      if (now && holds(now)) bought = true
    }
  return bought
}

// Before a new basket: every unfinished leg of this wallet's orders this week is looked at again, so a purchase that landed late is found first.
export async function recoverWeek(store: OrderStore, chain: Chain, owner: string, week: string, clock: Clock = realClock) {
  for (const o of store.all().filter((x) => x.owner === owner && x.week === week))
    for (const l of o.legs.filter((x) => canRetry(x) && reachedWallet(x))) await recover(store, chain, o.id, l, clock)
}

// A newer order of the same week that holds a leg means this one can no longer be retried: the week's budget is already spent there.
const otherOrderHolds = (all: Order[], order: Order) =>
  all.some((o) => o.id !== order.id && o.owner === order.owner && o.week === order.week && o.createdAt > order.createdAt && o.legs.some(holds))

// Looks at the chain again before offering anything. A leg is offered only when this very read succeeded and showed either an error at confirmed, or no signature past its expiry. An unreadable chain refuses.
export async function retryableLegs(
  store: OrderStore,
  chain: Chain,
  orderId: string,
  clock: Clock = realClock,
): Promise<OrderLeg[]> {
  const order = find(store, orderId)
  if (!order) throw new OrderError('Order not found')
  const looked = new Map<string, Observation>()
  const reads = await Promise.all(
    order.legs
      .filter((l) => canRetry(l) && l.signature)
      .map(async (l) => {
        const obs = await observeLeg(store, chain, orderId, l, clock)
        if (obs) looked.set(l.assetId, obs)
        return obs !== null
      }),
  )
  if (reads.includes(false)) throw new OrderError(UNREADABLE)
  for (const l of order.legs.filter((x) => canRetry(x) && reachedWallet(x))) await recover(store, chain, orderId, l, clock)
  const fresh = find(store, orderId)
  if (!fresh) throw new OrderError('Order not found')
  if (otherOrderHolds(store.all(), fresh)) return []
  const locked = lockedAssets(store.all(), fresh.week, fresh.owner)
  return fresh.legs.filter((l) => {
    if (!(canRetry(l) && !locked.has(l.assetId))) return false
    if (!l.signature || l.status === 'failed') return true
    const obs = looked.get(l.assetId)
    return !!obs && !obs.status && !!obs.searched && obs.blockHeight > l.lastValidBlockHeight
  })
}

// Gives the signatures a sign-and-send wallet returned to the intent legs saved before it was asked. The transaction the app built is dropped: the wallet sent its own.
// A leg that already holds a signature (history recovery got there first) keeps it, and the wallet's own is kept beside it to be read again: one filled leg never discards the others.
export function adoptSignatures(
  store: OrderStore,
  orderId: string,
  found: { assetId: string; signature: string }[],
  clock: Clock = realClock,
) {
  for (const f of found) {
    if (!f.signature) throw new OrderError('Wallet returned no signature')
    const done = patchLeg(store, orderId, f.assetId, '', (l) =>
      isIntent(l) ? { ...l, signature: f.signature, tx: '', walletSent: true, candidates: undefined, error: null, updatedAt: clock.now() } : l,
    )
    if (done?.signature === f.signature) continue
    const cur = find(store, orderId)?.legs.find((l) => l.assetId === f.assetId)
    if (!cur) throw new OrderError('No leg to give this signature to')
    if (cur.signature === f.signature || cur.prevSignatures.includes(f.signature)) continue
    patchLeg(store, orderId, f.assetId, cur.signature, (l) => ({ ...l, prevSignatures: [...l.prevSignatures, f.signature] }))
  }
}

// The wallet reported that it signed nothing for these legs, so an intent leg never reached the chain and its company may be bought again. A leg that holds a signature is never touched.
export function releaseIntents(
  store: OrderStore,
  orderId: string,
  assetIds: string[],
  reason: string,
  clock: Clock = realClock,
) {
  for (const id of assetIds)
    patchLeg(store, orderId, id, '', (l) =>
      isIntent(l) ? { ...l, status: 'failed', error: reason, updatedAt: clock.now() } : l,
    )
}

export type Resolution = 'adopted' | 'released' | 'waiting' | 'needs-confirmation' | 'ambiguous'

// A leg the wallet sent whose signature has not been seen on chain: it is unknown too, the signature only says what the wallet reported.
const isUnlanded = (l: OrderLeg) => !!l.walletSent && l.status === 'sent' && !!l.signature

// A leg with no signature, or a wallet-sent signature that never showed, is unknown, never failed. The chain decides: a status for the signature, then the wallet's history, where one matching purchase is adopted.
// Nothing found releases the leg only after RELEASE_AFTER_MS, a clean history read and status search, and the user saying their wallet shows no such purchase. It is never automatic.
export async function resolveUnknown(
  store: OrderStore,
  chain: Chain,
  orderId: string,
  assetId: string,
  userConfirmedNoPurchase: boolean,
  clock: Clock = realClock,
): Promise<Resolution> {
  const order = find(store, orderId)
  const leg = order?.legs.find((l) => l.assetId === assetId)
  if (!order || !leg || !(isIntent(leg) || isUnlanded(leg))) throw new OrderError('No unsigned leg to resolve')
  if (leg.signature) {
    let obs: Observation
    try {
      obs = await chain.observe(leg.signature, leg.startSlot)
    } catch {
      throw new OrderError(UNREADABLE)
    }
    if (obs.status) {
      patchLeg(store, orderId, assetId, leg.signature, (l) => ({ ...judge(l, obs, clock.now()), candidates: undefined }))
      return 'adopted'
    }
    if (!obs.searched) throw new OrderError(UNREADABLE)
  }
  let seen: History
  try {
    seen = await chain.history(order.owner, leg)
  } catch {
    throw new OrderError(UNREADABLE)
  }
  const { hits, candidates, clear } = unclaimed(store, { orderId, assetId }, seen)
  if (clear) {
    if (isIntent(leg)) adoptSignatures(store, orderId, [{ assetId, signature: hits[0] }], clock)
    else
      patchLeg(store, orderId, assetId, leg.signature, (l) => ({
        ...l,
        signature: hits[0],
        prevSignatures: [...l.prevSignatures, l.signature],
        candidates: undefined,
        misses: 0,
        error: null,
        updatedAt: clock.now(),
      }))
    return 'adopted'
  }
  const old = clock.now() - (leg.startedAt ?? leg.updatedAt) >= RELEASE_AFTER_MS
  if (candidates.length) {
    patchLeg(store, orderId, assetId, leg.signature, (l) =>
      l.candidates?.join() === candidates.join() ? l : { ...l, candidates, error: MATCHES, updatedAt: clock.now() },
    )
    if (!(old && userConfirmedNoPurchase)) return 'ambiguous'
  } else {
    if (!old) return 'waiting'
    if (!userConfirmedNoPurchase) return 'needs-confirmation'
  }
  const why = candidates.length ? 'Released: none of the possible matches was chosen' : 'Released: no purchase found in your wallet history'
  patchLeg(store, orderId, assetId, leg.signature, (l) => ({
    ...l,
    status: 'failed',
    declined: [...(l.declined ?? []), ...candidates],
    released: true,
    candidates: undefined,
    error: why,
    updatedAt: clock.now(),
  }))
  return 'released'
}

// Swaps each failed or expired leg for a newly signed one in one save. A pending or confirmed leg cannot be replaced.
export function restartLegs(store: OrderStore, orderId: string, fresh: OrderLeg[]): Order {
  const order = find(store, orderId)
  if (!order) throw new OrderError('Order not found')
  if (otherOrderHolds(store.all(), order)) throw new OrderError('Another order this week already holds legs')
  const locked = lockedAssets(store.all(), order.week, order.owner)
  const legs = order.legs.slice()
  const seen = new Set<string>()
  for (const f of fresh) {
    checkFresh(f)
    const i = legs.findIndex((l) => l.assetId === f.assetId)
    const old = legs[i]
    if (i < 0 || seen.has(f.assetId)) throw new OrderError('No earlier leg for this company in the order')
    if (!canRetry(old) || locked.has(f.assetId))
      throw new OrderError(old.name + ' is already bought or in progress this week')
    if (f.signature && (f.signature === old.signature || old.prevSignatures.includes(f.signature)))
      throw new OrderError('Retry needs a new signature')
    if (f.mint !== old.mint && !mintMayChange(old))
      throw new OrderError(TOKEN_MOVED)
    seen.add(f.assetId)
    legs[i] = {
      ...f,
      attempt: old.attempt + 1,
      handed: old.handed || old.walletSent,
      prevMints: f.mint === old.mint ? old.prevMints : [...(old.prevMints ?? []), old.mint],
      prevTries: f.mint === old.mint ? old.prevTries : [...(old.prevTries ?? []), ...[old.signature, ...old.prevSignatures].filter((s) => s && !old.prevTries?.some((t) => t.signature === s)).map((s) => triedAs(old, s))],
      prevSignatures: [...old.prevSignatures, old.signature].filter(Boolean),
      declined: old.declined,
      released: old.released,
      startSlot: old.startSlot ?? f.startSlot,
    }
  }
  const next = { ...order, legs }
  store.save(next)
  return next
}