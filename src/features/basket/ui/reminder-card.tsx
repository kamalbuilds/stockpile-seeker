import { useEffect, useState } from 'react'
import { View } from 'react-native'

import { InkButton, LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { disableFridayReminder, enableFridayReminder, openNotificationSettings, reminderState, type ReminderState } from '@/features/basket/ui/friday-reminder'
import { Label, Mono, Receipt } from '@/features/basket/ui/paper'

// Shown only once a first basket exists, and the permission prompt only appears when the user taps.
export function ReminderCard() {
  const [state, setState] = useState<ReminderState | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    void reminderState().then(setState, () => setFailed(true))
  }, [])
  if (state === null || failed) return null

  async function turnOn() {
    try {
      setState(await enableFridayReminder())
    } catch {
      setFailed(true)
    }
  }

  if (state === 'on') {
    return (
      <View style={{ gap: 2 }}>
        <Mono style={{ fontSize: 13 }}>Friday reminder is on, 5 pm.</Mono>
        <TextAction label="Turn off the reminder" onPress={() => void disableFridayReminder().then(() => setState('unasked'))} />
      </View>
    )
  }
  return (
    <Receipt>
      <Label>Friday reminder</Label>
      <Mono style={{ fontSize: 14, lineHeight: 20 }}>Get one nudge on Friday at 5 pm when your basket is ready. Nothing is bought until you approve.</Mono>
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
