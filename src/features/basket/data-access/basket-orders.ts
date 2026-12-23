import { useStore } from '@nanostores/react'
import type { Signature } from '@solana/kit'
import { atom } from 'nanostores'
import { createMMKV } from 'react-native-mmkv'

import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'

import { resume, settle, type Chain, type Order, type OrderStore, type SettleOptions } from '../util/order'
import { ataAddress } from '../util/verify-swap'

export { lastBasket } from '../util/order'
export type { LegStatus, Order, OrderLeg } from '../util/order'

const storage = createMMKV({ id: 'basket' })
const KEY = 'orders'
const NET_TIMEOUT_MS = 10_000
const net = () => ({ abortSignal: AbortSignal.timeout(NET_TIMEOUT_MS) })
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
// A purchase counts from a minute before the attempt began, so a clock that differs a little from the network's does not hide it.
const HISTORY_SLACK_S = 60
const HISTORY_DEPTH = 40

function load(): Order[] {
  try {
    return JSON.parse(storage.getString(KEY) ?? '[]') as Order[]
  } catch {
    return []
  }
}

const $orders = atom<Order[]>(load())

// Written synchronously: a signed leg is on disk before anything is sent.
export const orderStore: OrderStore = {
  all: () => $orders.get(),
  save(order) {
    const all = $orders.get()
    const next = all.some((o) => o.id === order.id) ? all.map((o) => (o.id === order.id ? order : o)) : [order, ...all]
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
    const blockHeight = Number(await mainnetRpc.getBlockHeight({ commitment: 'confirmed' }).send(net()))
    const { value } = await mainnetRpc
      .getSignatureStatuses([signature as Signature], { searchTransactionHistory: true })
      .send(net())
    const st = value[0]
    return {
      blockHeight,
      status: st ? { err: st.err, confirmation: st.confirmationStatus ?? 'processed' } : null,
      searched: true,
    }
  },
  // The wallet's own record: transactions on the owner's token accounts for this mint, since the attempt began, that moved about the leg's amount of that mint.
  async history(owner, leg) {
    const since = Math.floor((leg.startedAt ?? 0) / 1000) - HISTORY_SLACK_S
    const want = BigInt(leg.outAmount)
    const low = (want * 98n) / 100n
    const high = want * 2n
    const accounts = await Promise.all([ataAddress(owner, TOKEN, leg.mint), ataAddress(owner, TOKEN_2022, leg.mint)])
    const lists = await Promise.all(
      accounts.map((a) =>
        mainnetRpc
          .getSignaturesForAddress(a as Parameters<typeof mainnetRpc.getSignaturesForAddress>[0], {
            limit: HISTORY_DEPTH,
            commitment: 'confirmed',
          })
          .send(net()),
      ),
    )
    const sigs = lists
      .flat()
      .filter((s) => s.err === null && (s.blockTime === null || Number(s.blockTime) >= since))
      .map((s) => s.signature)
    const found: string[] = []
    for (const signature of new Set(sigs)) {
      const tx = await mainnetRpc
        .getTransaction(signature, { commitment: 'confirmed', encoding: 'json', maxSupportedTransactionVersion: 0 })
        .send(net())
      if (!tx?.meta || tx.meta.err !== null) continue
      const held = (rows: typeof tx.meta.postTokenBalances) =>
        BigInt((rows ?? []).find((r) => r.owner === owner && r.mint === leg.mint)?.uiTokenAmount.amount ?? '0')
      const moved = held(tx.meta.postTokenBalances) - held(tx.meta.preTokenBalances)
      const size = moved < 0n ? -moved : moved
      if (size >= low && size <= high) found.push(signature)
    }
    return found
  },
}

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
