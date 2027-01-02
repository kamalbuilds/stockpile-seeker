import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { useEffect } from 'react'
import { createMMKV } from 'react-native-mmkv'

import { useOrders } from '@/features/basket/data-access/basket-orders'
import { SHELF_API_URL } from '@/features/shelf/data-access/shelf-api'

import { createUsage, type UsageEvent } from '../util/usage'

const storage = createMMKV({ id: 'usage' })

const usage = createUsage({
  newId: () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''),
  now: Date.now,
  async send(payload) {
    // Development builds never count.
    if (__DEV__) return 'drop'
    const res = await fetch(`${SHELF_API_URL}/api/event`, {
      body: JSON.stringify(payload),
      headers: { 'Content-Type': 'application/json' },
      method: 'POST',
      signal: AbortSignal.timeout(8000),
    })
    return res.ok ? 'done' : res.status === 400 ? 'drop' : 'later'
  },
  storage,
})

// Counting is never allowed to fail a scan, a purchase or a share.
const quietly = (work: () => Promise<unknown>) => void Promise.resolve().then(work).catch(() => undefined)

export const track = (event: UsageEvent) => quietly(() => usage.track(event))

const $off = atom(usage.isOff())
export const useUsageOff = () => useStore($off)

export function setUsageOff(off: boolean) {
  usage.setOff(off)
  $off.set(off)
}

// Mounted once by the app layout: the first open, retries of anything unsent, and every confirmed basket, including one confirmed after an app restart.
export function useCountUsage() {
  const orders = useOrders()
  useEffect(() => track('first_open'), [])
  useEffect(() => quietly(() => usage.trackBought(orders)), [orders])
}
