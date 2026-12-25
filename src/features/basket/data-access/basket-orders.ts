import { useStore } from '@nanostores/react'
import { isSolanaError, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_UNSUPPORTED_TRANSACTION_VERSION, type Signature } from '@solana/kit'
import { atom } from 'nanostores'
import { createMMKV } from 'react-native-mmkv'

import { friendlyError } from '@/features/shell/util/friendly-error'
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

const rawChain: Chain = {
  async send(txBase64) {
    await mainnetRpc
      .sendTransaction(txBase64 as Parameters<typeof mainnetRpc.sendTransaction>[0], {
        encoding: 'base64',
        preflightCommitment: 'confirmed',
      })
      .send(net())
  },
  async observe(signature, since) {
    // Height and slot come from one answer of one node. The status counts as a search only when the node that answered it had reached that slot, and (for an attempt with a start slot) still keeps the slots since then.
    const { blockHeight, absoluteSlot } = await mainnetRpc.getEpochInfo({ commitment: 'confirmed' }).send(net())
    const { context, value } = await mainnetRpc
      .getSignatureStatuses([signature as Signature], { searchTransactionHistory: true })
      .send(net())
    const st = value[0]
    let searched = Number(context.slot) >= Number(absoluteSlot)
    if (searched && !st && since !== undefined) searched = Number(await mainnetRpc.getFirstAvailableBlock().send(net())) <= since
    return {
      blockHeight: Number(blockHeight),
      status: st ? { err: st.err, confirmation: st.confirmationStatus ?? 'processed' } : null,
      searched,
    }
  },
  // The wallet's own record since the attempt began: confirmed transactions on the owner's account for this mint that moved what the leg moves. Matched by what they did, never by position.
  // Any page that cannot be read throws, and so does a node that no longer keeps the slots since the attempt began, so a partial read is never "nothing found". A listed transaction that cannot be read is returned apart, for the person to decide.
  async history(owner, leg) {
    const sell = leg.side === 'sell'
    const inMint = leg.inMint ?? USDC
    const inAmount = BigInt(leg.inAmount ?? leg.micros)
    const lowestIn = (inAmount * 95n) / 100n
    const out = BigInt(leg.outAmount)
    const since = Math.floor((leg.startedAt ?? 0) / 1000) - HISTORY_SLACK_S
    const tooOld = (s: { slot: bigint; blockTime: bigint | null }) =>
      leg.startSlot !== undefined ? Number(s.slot) < leg.startSlot : s.blockTime !== null && Number(s.blockTime) < since
    const { absoluteSlot } = await mainnetRpc.getEpochInfo({ commitment: 'confirmed' }).send(net())
    if (leg.startSlot !== undefined && Number(await mainnetRpc.getFirstAvailableBlock().send(net())) > leg.startSlot)
      throw new Error('The node no longer keeps the slots since this attempt began')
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
            minContextSlot: absoluteSlot,
          })
          .send(net())
        for (const s of rows) if (s.err === null && !tooOld(s)) listed.add(s.signature)
        const last = rows[rows.length - 1]
        if (rows.length < HISTORY_PAGE || tooOld(last)) break
        before = last.signature
      }
    }
    const read = async (signature: string) => {
      try {
        return await mainnetRpc
          .getTransaction(signature as Signature, { commitment: 'confirmed', encoding: 'json', maxSupportedTransactionVersion: 1 })
          .send(net())
      } catch (e) {
        if (isSolanaError(e, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_UNSUPPORTED_TRANSACTION_VERSION)) return null
        throw e
      }
    }
    const found: string[] = []
    const unreadable: string[] = []
    for (const signature of listed) {
      const tx = await read(signature)
      if (!tx?.meta) {
        unreadable.push(signature)
        continue
      }
      if (tx.meta.err !== null) continue
      const held = (rows: typeof tx.meta.postTokenBalances, mint: string) =>
        (rows ?? [])
          .filter((r) => r.owner === owner && r.mint === mint)
          .reduce((sum, r) => sum + BigInt(r.uiTokenAmount.amount), 0n)
      const change = (mint: string) => held(tx.meta!.postTokenBalances, mint) - held(tx.meta!.preTokenBalances, mint)
      if (sell) {
        // A sale: the token leaves and USDC arrives.
        if (-change(leg.mint) * 100n >= out * 95n && -change(leg.mint) * 100n <= out * 110n && change(USDC) >= lowestIn) found.push(signature)
        continue
      }
      const gained = change(leg.mint)
      let spent = -change(inMint)
      if (inMint === WSOL) {
        const at = tx.transaction.message.accountKeys.findIndex((k) => String(k) === owner)
        const lamports = at < 0 ? 0n : BigInt(tx.meta.preBalances[at] ?? 0) - BigInt(tx.meta.postBalances[at] ?? 0)
        spent += lamports
      }
      const cap = inMint === WSOL ? inAmount + MAX_SOL_EXTRA_LAMPORTS : inAmount
      if (gained * 100n >= out * 95n && gained * 100n <= out * 110n && spent >= lowestIn && spent <= cap) found.push(signature)
    }
    return { found, unreadable }
  },
}

// A failure that is saved on a leg is saved in plain words: no exception name, error code or link ever reaches a stored order.
const plain = (e: unknown, sending = false): never => {
  throw new Error(friendlyError(e, sending))
}
export const chain: Chain = {
  ...rawChain,
  send: (txBase64) => rawChain.send(txBase64).catch((e) => plain(e, true)),
  observe: (signature, since) => rawChain.observe(signature, since).catch(plain),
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
