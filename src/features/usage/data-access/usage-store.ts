import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { useEffect } from 'react'
import { Alert } from 'react-native'
import { createMMKV } from 'react-native-mmkv'

import { useOrders } from '@/features/basket/data-access/basket-orders'
import { SHELF_API_URL } from '@/features/shelf/data-access/shelf-api'

import { createUsage, type UsageEvent } from '../util/usage'

const storage = createMMKV({ id: 'usage' })

const request = (method: 'POST' | 'DELETE', body: object) =>
  fetch(`${SHELF_API_URL}/api/event`, {
    body: JSON.stringify(body),
    headers: { 'Content-Type': 'application/json' },
    method,
    signal: AbortSignal.timeout(8000),
  })

// Two plain buttons of the same kind, and no way past without picking one.
const ask = () =>
  new Promise<boolean>((resolve) => {
    Alert.alert(
      'Count how you use Stockpile?',
      'If you say yes, steps such as a scan or a bought Friday basket are recorded under a random number. Never your wallet, amounts, products or location. You can switch this off in Settings, which also deletes what was sent.',
      [
        { onPress: () => answered(false, resolve), text: 'No' },
        { onPress: () => answered(true, resolve), text: 'Yes' },
      ],
      { cancelable: false },
    )
  })

const usage = createUsage({
  ask,
  erase: async (id) => (await request('DELETE', { id })).ok,
  newId: () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''),
  now: Date.now,
  async send(payload) {
    // Development builds never count.
    if (__DEV__) return 'drop'
    const res = await request('POST', payload)
    return res.ok ? 'done' : res.status === 400 ? 'drop' : 'later'
  },
  storage,
})

const $on = atom(usage.isOn())
export const useUsageOn = () => useStore($on)

function answered(yes: boolean, resolve: (yes: boolean) => void) {
  $on.set(yes)
  resolve(yes)
}

// Counting is never allowed to fail a scan, a purchase or a share.
const quietly = (work: () => Promise<unknown>) => void Promise.resolve().then(work).catch(() => undefined)

export const track = (event: UsageEvent) => quietly(() => usage.track(event))

export function setUsageOn(on: boolean) {
  $on.set(on)
  quietly(() => usage.setOn(on))
}

// Mounted once by the app layout: retries of anything unsent or not yet deleted, and every confirmed basket, including one confirmed after an app restart.
export function useCountUsage() {
  const orders = useOrders()
  const on = useUsageOn()
  useEffect(() => quietly(() => usage.flush()), [])
  useEffect(() => quietly(() => usage.trackBought(orders)), [on, orders])
}
