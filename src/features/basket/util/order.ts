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
  blockHeight: number
}

export interface OrderStore {
  all(): Order[]
  save(order: Order): void
}

// observe must read the block height BEFORE the signature status, so a landing between the two reads can never look like an expiry.
export interface Chain {
  send(txBase64: string): Promise<unknown>
  observe(signature: string): Promise<Observation>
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

// Consecutive polls that see no signature past lastValidBlockHeight before a leg counts as expired.
export const EXPIRY_MISSES = 2

const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) }

export const isPending = (l: OrderLeg) => l.status === 'signed' || l.status === 'sent'
export const canRetry = (l: OrderLeg) => l.status === 'failed' || l.status === 'expired'
const holds = (l: OrderLeg) => isPending(l) || l.status === 'confirmed'

const message = (e: unknown) => (e instanceof Error ? e.message : String(e))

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
    if (st.err != null)
      return {
        ...leg,
        status: 'failed',
        misses: 0,
        error: 'Rejected on chain: ' + JSON.stringify(st.err).slice(0, 120),
        updatedAt: now,
      }
    if (st.confirmation === 'confirmed' || st.confirmation === 'finalized')
      return { ...leg, status: 'confirmed', misses: 0, error: null, updatedAt: now }
    return { ...leg, status: 'sent', misses: 0, updatedAt: now }
  }
  if (obs.blockHeight > leg.lastValidBlockHeight) {
    const misses = leg.misses + 1
    return { ...leg, misses, status: misses >= EXPIRY_MISSES ? 'expired' : leg.status, updatedAt: now }
  }
  return leg.misses ? { ...leg, misses: 0, updatedAt: now } : leg
}

// A wallet that only signs and sends gives no signature until after it has sent: that leg is saved first as an intent, sent and unsigned, and holds its company until adoptSignatures.
export const isIntent = (l: OrderLeg) => l.status === 'sent' && l.signature === ''

function checkFresh(l: OrderLeg) {
  const bad =
    (l.status !== 'signed' && !isIntent(l)) ||
    (l.status === 'signed' && !l.signature) ||
    !l.assetId ||
    !l.mint ||
    !l.tx ||
    !Number.isInteger(l.micros) ||
    l.micros <= 0 ||
    !Number.isInteger(l.lastValidBlockHeight) ||
    l.lastValidBlockHeight <= 0
  if (bad) throw new OrderError('Leg is not a signed or intent leg with a transaction and expiry')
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

async function observeLeg(store: OrderStore, chain: Chain, orderId: string, leg: OrderLeg, clock: Clock) {
  try {
    const obs = await chain.observe(leg.signature)
    patchLeg(store, orderId, leg.assetId, leg.signature, (l) => judge(l, obs, clock.now()))
  } catch (e) {
    patchLeg(store, orderId, leg.assetId, leg.signature, (l) =>
      l.status === 'confirmed' || l.status === 'failed' ? l : { ...l, error: message(e), updatedAt: clock.now() },
    )
  }
}

// On timeout the legs stay pending. Never failed: a slow signature may still land.
export async function settle(
  store: OrderStore,
  chain: Chain,
  orderId: string,
  opts: SettleOptions = {},
): Promise<Order | undefined> {
  const { timeoutMs = 90_000, intervalMs = 1500, clock = realClock } = opts
  const start = clock.now()
  for (let round = 1; ; round++) {
    const pending = find(store, orderId)?.legs.filter((l) => isPending(l) && l.signature) ?? []
    if (!pending.length) break
    await Promise.all(pending.map((l) => observeLeg(store, chain, orderId, l, clock)))
    if (round % 5 === 0)
      await push(
        store,
        chain,
        orderId,
        find(store, orderId)?.legs.filter((l) => isPending(l) && l.signature) ?? [],
        clock,
      )
    if (clock.now() - start >= timeoutMs) break
    await clock.sleep(intervalMs)
  }
  return find(store, orderId)
}

// After an app kill: resend what was signed but maybe never sent, look once more at expired legs, then poll.
export async function resume(store: OrderStore, chain: Chain, opts: SettleOptions = {}) {
  const clock = opts.clock ?? realClock
  const open = store.all().filter((o) => o.legs.some((l) => (isPending(l) && l.signature) || l.status === 'expired'))
  await Promise.all(
    open.map(async (o) => {
      await broadcast(store, chain, o.id, clock)
      await Promise.all(
        o.legs.filter((l) => l.status === 'expired').map((l) => observeLeg(store, chain, o.id, l, clock)),
      )
      await settle(store, chain, o.id, opts)
    }),
  )
}

// Looks at the chain again before offering anything: a signature judged lost may have landed, and then it is confirmed, not retryable.
export async function retryableLegs(
  store: OrderStore,
  chain: Chain,
  orderId: string,
  clock: Clock = realClock,
): Promise<OrderLeg[]> {
  const order = find(store, orderId)
  if (!order) throw new OrderError('Order not found')
  await Promise.all(order.legs.filter(canRetry).map((l) => observeLeg(store, chain, orderId, l, clock)))
  const fresh = find(store, orderId)
  if (!fresh) throw new OrderError('Order not found')
  const locked = lockedAssets(store.all(), fresh.week)
  return fresh.legs.filter((l) => canRetry(l) && !locked.has(l.assetId))
}

// Gives the signatures a sign-and-send wallet returned to the intent legs saved before it was asked.
export function adoptSignatures(
  store: OrderStore,
  orderId: string,
  found: { assetId: string; signature: string }[],
  clock: Clock = realClock,
) {
  for (const f of found) {
    if (!f.signature) throw new OrderError('Wallet returned no signature')
    patchLeg(store, orderId, f.assetId, '', (l) => ({
      ...l,
      signature: f.signature,
      error: null,
      updatedAt: clock.now(),
    }))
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
    patchLeg(store, orderId, id, '', (l) => ({ ...l, status: 'failed', error: reason, updatedAt: clock.now() }))
}

// Swaps each failed or expired leg for a newly signed one in one save. A pending or confirmed leg cannot be replaced.
export function restartLegs(store: OrderStore, orderId: string, fresh: OrderLeg[]): Order {
  const order = find(store, orderId)
  if (!order) throw new OrderError('Order not found')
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
    legs[i] = { ...f, attempt: old.attempt + 1, prevSignatures: [...old.prevSignatures, old.signature].filter(Boolean) }
  }
  const next = { ...order, legs }
  store.save(next)
  return next
}
