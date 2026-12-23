import { useStore } from '@nanostores/react'
import type { Signature } from '@solana/kit'
import { atom } from 'nanostores'
import { createMMKV } from 'react-native-mmkv'

import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'

import { resume, settle, type Chain, type Order, type OrderStore } from '../util/order'

export { lastBasket } from '../util/order'
export type { LegStatus, Order, OrderLeg } from '../util/order'

const storage = createMMKV({ id: 'basket' })
const KEY = 'orders'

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
      .send()
  },
  async observe(signature) {
    const blockHeight = Number(await mainnetRpc.getBlockHeight({ commitment: 'confirmed' }).send())
    const { value } = await mainnetRpc
      .getSignatureStatuses([signature as Signature], { searchTransactionHistory: true })
      .send()
    const st = value[0]
    return { blockHeight, status: st ? { err: st.err, confirmation: st.confirmationStatus ?? 'processed' } : null }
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
export function settleOrder(orderId: string): Promise<Order | undefined> {
  const live = flights.get(orderId)
  if (live) return live as Promise<Order | undefined>
  const run = settle(orderStore, chain, orderId).finally(() => flights.delete(orderId))
  flights.set(orderId, run)
  return run
}

let resuming: Promise<void> | null = null

// Call on app open: resends what was signed, looks again at expired legs, polls everything still pending.
export function resumePending(): Promise<void> {
  if (!resuming) resuming = resume(orderStore, chain).finally(() => (resuming = null))
  return resuming
}
