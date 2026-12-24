import { useStore } from '@nanostores/react'
import type { Signature } from '@solana/kit'
import { atom } from 'nanostores'
import { createMMKV } from 'react-native-mmkv'

import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'

import { resume, settle, trackStore, type Chain, type Order, type OrderStore, type SettleOptions } from '../util/order'
import { ataAddress, USDC, WSOL } from '../util/verify-swap'

export { lastBasket } from '../util/order'
export type { LegStatus, Order, OrderLeg } from '../util/order'

const storage = createMMKV({ id: 'basket' })
const KEY = 'orders'
const NET_TIMEOUT_MS = 10_000
const net = () => ({ abortSignal: AbortSignal.timeout(NET_TIMEOUT_MS) })
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
// Only for records saved without a start slot: a purchase counts from an hour before the attempt began, so a phone clock that is wrong does not hide it.
const HISTORY_SLACK_S = 3600
const HISTORY_PAGE = 100
const HISTORY_PAGES = 20
// Fees and account rent a SOL buy may add on top of the amount it swaps.
const MAX_SOL_EXTRA_LAMPORTS = 10_000_000n

// Text that cannot be read is kept under its own key, never overwritten, and new purchases are blocked: an empty list here would open the week for a second purchase.
let damaged = false
function load(): Order[] {
  const raw = storage.getString(KEY)
  if (raw === undefined) return []
  try {
    const orders = JSON.parse(raw) as unknown
    if (Array.isArray(orders)) return orders as Order[]
  } catch {
    // falls through to keep the raw text
  }
  storage.set(KEY + '.unreadable', raw)
  damaged = true
  return []
}

const $orders = atom<Order[]>(load())

// Written synchronously: a signed leg is on disk before anything is sent.
export const orderStore: OrderStore = {
  all: () => $orders.get(),
  damaged: () => damaged,
  save(order) {
    const all = $orders.get()
    const next = all.some((o) => o.id === order.id) ? all.map((o) => (o.id === order.id ? order : o)) : [order, ...all]
    storage.set(KEY, JSON.stringify(next))
    $orders.set(next)
  },
  remove(orderId) {
    const next = $orders.get().filter((o) => o.id !== orderId)
    storage.set(KEY, JSON.stringify(next))
    $orders.set(next)
  },
}

// The block height is read before the signature status, so a landing between the two reads can never look like an expiry.
export const chain: Chain = {
  async send(txBase64) {
    await mainnetRpc
      .sendTransaction(txBase64 as Parameters<typeof mainnetRpc.sendTransaction>[0], {
        encoding: 'base64',
        preflightCommitment: 'confirmed',
      })
      .send(net())
  },
  async observe(signature) {
    // The node's confirmed position is read BEFORE the status, and the status counts as a search only when the node that answered had reached that position.
    const [blockHeight, slot] = await Promise.all([
      mainnetRpc.getBlockHeight({ commitment: 'confirmed' }).send(net()),
      mainnetRpc.getSlot({ commitment: 'confirmed' }).send(net()),
    ])
    const { context, value } = await mainnetRpc
      .getSignatureStatuses([signature as Signature], { searchTransactionHistory: true })
      .send(net())
    const st = value[0]
    return {
      blockHeight: Number(blockHeight),
      status: st ? { err: st.err, confirmation: st.confirmationStatus ?? 'processed' } : null,
      searched: Number(context.slot) >= Number(slot),
    }
  },
  // The wallet's own record since the attempt began: confirmed transactions on the owner's account for this mint that spent the leg's input and brought in at least its minimum output. Matched by what they did, never by position.
  // Any page or transaction that cannot be read throws, so a partial read is never "nothing found".
  async history(owner, leg) {
    const inMint = leg.inMint ?? USDC
    const inAmount = BigInt(leg.inAmount ?? leg.micros)
    const lowestIn = (inAmount * 95n) / 100n
    const minOut = (BigInt(leg.outAmount) * 95n) / 100n
    const since = Math.floor((leg.startedAt ?? 0) / 1000) - HISTORY_SLACK_S
    const tooOld = (s: { slot: bigint; blockTime: bigint | null }) =>
      leg.startSlot !== undefined ? Number(s.slot) < leg.startSlot : s.blockTime !== null && Number(s.blockTime) < since
    const accounts = await Promise.all([ataAddress(owner, TOKEN, leg.mint), ataAddress(owner, TOKEN_2022, leg.mint)])
    const listed = new Set<string>()
    for (const a of accounts) {
      let before: Signature | undefined
      for (let page = 0; ; page++) {
        if (page >= HISTORY_PAGES) throw new Error('The wallet history is longer than can be read')
        const rows = await mainnetRpc
          .getSignaturesForAddress(a as Parameters<typeof mainnetRpc.getSignaturesForAddress>[0], {
            limit: HISTORY_PAGE,
            before,
            commitment: 'confirmed',
          })
          .send(net())
        for (const s of rows) if (s.err === null && !tooOld(s)) listed.add(s.signature)
        const last = rows[rows.length - 1]
        if (rows.length < HISTORY_PAGE || tooOld(last)) break
        before = last.signature
      }
    }
    const found: string[] = []
    for (const signature of listed) {
      const tx = await mainnetRpc
        .getTransaction(signature as Signature, { commitment: 'confirmed', encoding: 'json', maxSupportedTransactionVersion: 0 })
        .send(net())
      if (!tx?.meta) throw new Error('A listed transaction could not be read')
      if (tx.meta.err !== null) continue
      const held = (rows: typeof tx.meta.postTokenBalances, mint: string) =>
        (rows ?? [])
          .filter((r) => r.owner === owner && r.mint === mint)
          .reduce((sum, r) => sum + BigInt(r.uiTokenAmount.amount), 0n)
      const gained = held(tx.meta.postTokenBalances, leg.mint) - held(tx.meta.preTokenBalances, leg.mint)
      let spent = held(tx.meta.preTokenBalances, inMint) - held(tx.meta.postTokenBalances, inMint)
      if (inMint === WSOL) {
        const at = tx.transaction.message.accountKeys.findIndex((k) => String(k) === owner)
        const lamports = at < 0 ? 0n : BigInt(tx.meta.preBalances[at] ?? 0) - BigInt(tx.meta.postBalances[at] ?? 0)
        if (lamports > spent) spent = lamports
      }
      const cap = inMint === WSOL ? inAmount + MAX_SOL_EXTRA_LAMPORTS : inAmount
      if (gained >= minOut && spent >= lowestIn && spent <= cap) found.push(signature)
    }
    return found
  },
}

trackStore(orderStore)

export function getOrders(): Order[] {
  return $orders.get()
}

export function useOrders(): Order[] {
  return useStore($orders)
}

const flights = new Map<string, Promise<unknown>>()

// One poll loop per order: a second caller waits on the first instead of starting another.
export function settleOrder(orderId: string, opts?: SettleOptions): Promise<Order | undefined> {
  const live = flights.get(orderId)
  if (live) return live as Promise<Order | undefined>
  const run = settle(orderStore, chain, orderId, opts).finally(() => flights.delete(orderId))
  flights.set(orderId, run)
  return run
}

let resuming: Promise<void> | null = null

// Call on app open: resends what was signed, looks again at expired legs, polls everything still pending.
export function resumePending(opts?: SettleOptions): Promise<void> {
  if (!resuming) resuming = resume(orderStore, chain, opts).finally(() => (resuming = null))
  return resuming
}
