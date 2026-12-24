export type LegStatus = 'signed' | 'sent' | 'confirmed' | 'failed' | 'expired'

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
  // The wallet sent this transaction and may have replaced its blockhash, so the saved expiry proves nothing and the leg never expires by itself.
  walletSent?: boolean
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
  // True only when the status was read with a search of transaction history and the read succeeded. A null status without it proves nothing.
  searched?: boolean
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
  observe(signature: string): Promise<Observation>
  // Signatures of the owner's confirmed transactions that bought or sold this leg (same mint, same amount). Throws when any read fails: a partial read must never look like "nothing found".
  history(owner: string, leg: OrderLeg): Promise<string[]>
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
const holds = (l: OrderLeg) => isPending(l) || l.status === 'confirmed'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

// kit returns every integer of a signature status as a BigInt, which JSON.stringify refuses.
export function encodeErr(err: unknown): string {
  try {
    return JSON.stringify(err, (_, v) => (typeof v === 'bigint' ? v.toString() : v)) ?? String(err)
  } catch {
    return String(err)
  }
}

export function lockedAssets(orders: Order[], week: string): Set<string> {
  const out = new Set<string>()
  for (const o of orders) if (o.week === week) for (const l of o.legs) if (holds(l)) out.add(l.assetId)
  return out
}

// The confirmed legs of the newest order that bought anything: what "same as last time" repeats.
export function lastBasket(orders: Order[]): { assetId: string; micros: number }[] {
  const bought = orders
    .filter((o) => o.legs.some((l) => l.status === 'confirmed'))
    .sort((a, b) => b.createdAt - a.createdAt)[0]
  return bought
    ? bought.legs.filter((l) => l.status === 'confirmed').map((l) => ({ assetId: l.assetId, micros: l.micros }))
    : []
}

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
          error: 'Rejected on chain: ' + encodeErr(st.err).slice(0, 120),
          updatedAt: now,
        }
      return { ...leg, status: 'confirmed', misses: 0, error: null, updatedAt: now }
    }
    return { ...leg, status: 'sent', misses: 0, updatedAt: now }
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

function checkLocks(orders: Order[], week: string, legs: OrderLeg[]) {
  const locked = lockedAssets(orders, week)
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
  checkLocks(all, order.week, order.legs)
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
  checkLocks(all, order.week, legs)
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
  checkLocks(all, order.week, legs)
  const saved = { ...order, legs: next }
  store.save(saved)
  return saved
}

const neverSent = (l: OrderLeg) => l.status === 'failed' && !l.signature && !l.tx

// The wallet gave nothing at the first approval: the order that only held unsent legs goes, so the same basket can be bought again.
export function dropOrder(store: OrderStore, orderId: string) {
  const order = store.all().find((o) => o.id === orderId)
  if (!order) return
  if (!order.legs.every(neverSent)) throw new OrderError('An order with a signed or sent leg cannot be removed')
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
    const obs = await chain.observe(leg.signature)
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
const reachedWallet = (l: OrderLeg) => !!(l.signature || l.tx || l.prevSignatures.length)
const REREAD_MAX_AGE_MS = 7 * 86_400_000

const knownSignatures = (store: OrderStore) =>
  new Set([store, ...tracked].flatMap((s) => s.all().flatMap((o) => o.legs.flatMap((l) => [l.signature, ...l.prevSignatures]))))

// Reads every signature ever recorded for the leg, then the wallet's history since the attempt began. A purchase found is adopted as the leg's own, and a leg bought twice says so. An unreadable answer throws: it is never "nothing found".
async function recover(store: OrderStore, chain: Chain, orderId: string, leg: OrderLeg, clock: Clock): Promise<void> {
  const order = find(store, orderId)
  if (!order) return
  const mine = [leg.signature, ...leg.prevSignatures].filter(Boolean)
  const landed: { signature: string; confirmed: boolean }[] = []
  let hits: string[] = []
  try {
    for (const signature of mine) {
      const obs = await chain.observe(signature)
      if (obs.status && obs.status.err == null) landed.push({ signature, confirmed: obs.status.confirmation !== 'processed' })
    }
    if (leg.status !== 'confirmed' && !landed.length) {
      const known = knownSignatures(store)
      hits = [...new Set(await chain.history(order.owner, leg))].filter((s) => s && !known.has(s))
    }
  } catch {
    throw new OrderError(UNREADABLE)
  }
  if (hits.length > 1) throw new OrderError('Your wallet shows more than one purchase of this stock. Check your wallet.')
  const found = landed[0]?.signature ?? hits[0]
  if (leg.status === 'confirmed') {
    if (landed.some((l) => l.signature !== leg.signature))
      patchLeg(store, orderId, leg.assetId, leg.signature, (l) => ({
        ...l,
        error: 'An earlier attempt of this purchase also landed. Check your wallet.',
      }))
    return
  }
  if (!found) return
  patchLeg(store, orderId, leg.assetId, leg.signature, (l) => ({
    ...l,
    signature: found,
    prevSignatures: [...new Set([...l.prevSignatures, l.signature].filter((s) => s && s !== found))],
    status: landed[0]?.confirmed ? 'confirmed' : 'sent',
    tx: landed[0] ? l.tx : '',
    walletSent: l.walletSent || !landed[0],
    misses: 0,
    error: null,
    updatedAt: clock.now(),
  }))
}

// Before a new basket: every unfinished leg of this wallet's orders this week is looked at again, so a purchase that landed late is found first.
export async function recoverWeek(store: OrderStore, chain: Chain, owner: string, week: string, clock: Clock = realClock) {
  for (const o of store.all().filter((x) => x.owner === owner && x.week === week))
    for (const l of o.legs.filter((x) => canRetry(x) && reachedWallet(x))) await recover(store, chain, o.id, l, clock)
}

// A newer order of the same week that holds a leg means this one can no longer be retried: the week's budget is already spent there.
const otherOrderHolds = (all: Order[], order: Order) =>
  all.some((o) => o.id !== order.id && o.week === order.week && o.createdAt > order.createdAt && o.legs.some(holds))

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
  const locked = lockedAssets(store.all(), fresh.week)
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
      isIntent(l) ? { ...l, signature: f.signature, tx: '', walletSent: true, error: null, updatedAt: clock.now() } : l,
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
      obs = await chain.observe(leg.signature)
    } catch {
      throw new OrderError(UNREADABLE)
    }
    if (obs.status) {
      patchLeg(store, orderId, assetId, leg.signature, (l) => judge(l, obs, clock.now()))
      return 'adopted'
    }
    if (!obs.searched) throw new OrderError(UNREADABLE)
  }
  let found: string[]
  try {
    found = await chain.history(order.owner, leg)
  } catch {
    throw new OrderError(UNREADABLE)
  }
  const known = knownSignatures(store)
  const hits = [...new Set(found.filter((sig) => sig && !known.has(sig)))]
  if (hits.length > 1) return 'ambiguous'
  if (hits.length === 1) {
    if (isIntent(leg)) adoptSignatures(store, orderId, [{ assetId, signature: hits[0] }], clock)
    else
      patchLeg(store, orderId, assetId, leg.signature, (l) => ({
        ...l,
        signature: hits[0],
        prevSignatures: [...l.prevSignatures, l.signature],
        misses: 0,
        error: null,
        updatedAt: clock.now(),
      }))
    return 'adopted'
  }
  if (clock.now() - (leg.startedAt ?? leg.updatedAt) < RELEASE_AFTER_MS) return 'waiting'
  if (!userConfirmedNoPurchase) return 'needs-confirmation'
  const why = 'Released: no purchase found in your wallet history'
  if (isIntent(leg)) releaseIntents(store, orderId, [assetId], why, clock)
  else patchLeg(store, orderId, assetId, leg.signature, (l) => ({ ...l, status: 'failed', error: why, updatedAt: clock.now() }))
  return 'released'
}

// Swaps each failed or expired leg for a newly signed one in one save. A pending or confirmed leg cannot be replaced.
export function restartLegs(store: OrderStore, orderId: string, fresh: OrderLeg[]): Order {
  const order = find(store, orderId)
  if (!order) throw new OrderError('Order not found')
  if (otherOrderHolds(store.all(), order)) throw new OrderError('Another order this week already holds legs')
  const locked = lockedAssets(store.all(), order.week)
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
    seen.add(f.assetId)
    legs[i] = {
      ...f,
      attempt: old.attempt + 1,
      prevSignatures: [...old.prevSignatures, old.signature].filter(Boolean),
      startSlot: old.startSlot ?? f.startSlot,
    }
  }
  const next = { ...order, legs }
  store.save(next)
  return next
}