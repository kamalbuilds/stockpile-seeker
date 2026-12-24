import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { createMMKV } from 'react-native-mmkv'

import { chain } from '@/features/basket/data-access/basket-orders'
import { isIntent, releaseIntents, resume, settle, type Order, type OrderStore } from '@/features/basket/util/order'

const storage = createMMKV({ id: 'sells' })
const KEY = 'orders'

// Text that cannot be read is kept under its own key, never overwritten. Selling stays open: it re-reads the chain balance before every sale.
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
  return []
}

const $sells = atom<Order[]>(load())

// Sales live in their own store so a basket's week locks and "same as last time" never see them. Written synchronously: a signed sale is on disk before anything is sent.
// Leg fields in this store: mint is the token sold, outAmount the raw units sold, micros the USDC the quote returned.
export const sellStore: OrderStore = {
  all: () => $sells.get(),
  save(order) {
    const all = $sells.get()
    const next = all.some((o) => o.id === order.id) ? all.map((o) => (o.id === order.id ? order : o)) : [order, ...all]
    storage.set(KEY, JSON.stringify(next))
    $sells.set(next)
  },
}

export function getSells(): Order[] {
  return $sells.get()
}

export function useSells(): Order[] {
  return useStore($sells)
}

const flights = new Map<string, Promise<unknown>>()

// One poll loop per sale: a second caller waits on the first instead of starting another.
export function settleSell(orderId: string): Promise<Order | undefined> {
  const live = flights.get(orderId)
  if (live) return live as Promise<Order | undefined>
  const run = settle(sellStore, chain, orderId).finally(() => flights.delete(orderId))
  flights.set(orderId, run)
  return run
}

let resuming: Promise<void> | null = null

// Call on app open: resends what was signed, looks again at expired legs, polls every sale still pending.
// Sales being approved in this app right now. Their intent record is live, not left over from an app that was closed.
export const openSales = new Set<string>()

export function resumeSells(): Promise<void> {
  if (!resuming) {
    // A sale only ever signs, so an intent left on disk was never sent: the app closed before the wallet signed.
    for (const o of sellStore.all())
      if (!openSales.has(o.id)) releaseIntents(sellStore, o.id, o.legs.filter(isIntent).map((l) => l.assetId), 'The app closed before the wallet signed. Nothing was sold.')
    resuming = resume(sellStore, chain).finally(() => (resuming = null))
  }
  return resuming
}
