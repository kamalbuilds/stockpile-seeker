import { reminderAction } from '@/features/basket/util/buy-gate'
import { useBuyGate } from '@/features/basket/ui/use-buy-gate'
import { useStore } from '@nanostores/react'
import { useEffect, useRef, useState } from 'react'
import { AppState, View } from 'react-native'

import { useOrders } from '@/features/basket/data-access/basket-orders'
import { InkButton, LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { $reminder, disableFridayReminder, enableFridayReminder, openNotificationSettings, reminderState, scheduleFridayReminders } from '@/features/basket/ui/friday-reminder'
import { Label, Mono, Receipt } from '@/features/basket/ui/paper'

// Shown only once a first basket exists, and the permission prompt only appears when the user taps.
export function ReminderCard() {
  const state = useStore($reminder)
  const gate = useBuyGate()
  const gateRef = useRef(gate)
  useEffect(() => {
    gateRef.current = gate
  })
  const action = reminderAction(gate, state === 'on')
  const [failed, setFailed] = useState(false)
  const made = useOrders()
    .filter((o) => o.legs.length > 0)
    .map((o) => o.week)
    .sort()
    .join()
  useEffect(() => {
    if (action === 'book') void scheduleFridayReminders(new Set(made ? made.split(',') : [])).catch(() => setFailed(true))
  }, [action, made])
  useEffect(() => {
    const load = () => void reminderState().catch(() => setFailed(true))
    load()
    const sub = AppState.addEventListener('change', (s) => s === 'active' && load())
    return () => sub.remove()
  }, [])
  if (state === null || failed || gate.state !== 'allowed') return null

  async function turnOn() {
    try {
      await enableFridayReminder(new Set(made ? made.split(',') : []), () => gateRef.current.state === 'allowed')
    } catch {
      setFailed(true)
    }
  }

  if (state === 'on') {
    return (
      <View style={{ gap: 2 }}>
        <Mono style={{ fontSize: 13 }}>Friday reminder is on. It comes on Friday evening.</Mono>
        <TextAction label="Turn off the reminder" onPress={() => void disableFridayReminder()} />
      </View>
    )
  }
  return (
    <Receipt>
      <Label>Friday reminder</Label>
      <Mono style={{ fontSize: 14, lineHeight: 20 }}>Get one nudge on Friday evening when your basket is ready. Nothing is bought until you approve.</Mono>
      {state === 'denied' ? (
        <>
          <Notice title="Notifications are off for this app" tone="warn">Turn them on in your phone settings to get the Friday reminder.</Notice>
          <LineButton label="Open settings" onPress={() => void openNotificationSettings()} />
        </>
      ) : (
        <InkButton label="Remind me on Fridays" onPress={() => void turnOn()} />
      )}
    </Receipt>
  )
}
