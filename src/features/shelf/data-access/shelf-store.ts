import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { createMMKV } from 'react-native-mmkv'

export interface ShelfItem {
  key: string
  assetId: string
  company: string
  symbol: string
  product: string | null
  brand: string | null
  image: string | null
  code: string | null
  scannedAt: number
  priceAtScan: number | null
}

const storage = createMMKV({ id: 'shelf' })
const KEY = 'items'

function load(): ShelfItem[] {
  try {
    return JSON.parse(storage.getString(KEY) ?? '[]') as ShelfItem[]
  } catch {
    return []
  }
}

const $items = atom<ShelfItem[]>(load())

function save(items: ShelfItem[]) {
  storage.set(KEY, JSON.stringify(items))
  $items.set(items)
}

export function addToShelf(item: Omit<ShelfItem, 'key' | 'scannedAt'>) {
  const key = item.code ?? item.assetId
  const existing = $items.get().find((i) => i.key === key)
  if (existing) return existing
  const next = { ...item, key, scannedAt: Date.now() }
  save([next, ...$items.get()])
  return next
}

export function removeFromShelf(key: string) {
  save($items.get().filter((i) => i.key !== key))
}

export function useShelf() {
  return useStore($items)
}
