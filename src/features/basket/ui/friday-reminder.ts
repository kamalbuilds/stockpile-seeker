import * as Notifications from 'expo-notifications'
import { AndroidImportance } from 'expo-notifications'
import { atom } from 'nanostores'
import { Linking, Platform } from 'react-native'
import { createMMKV } from 'react-native-mmkv'

import { openWeek } from '@/features/basket/util/basket'
import { fridayReminderTimes, reminderMinute } from '@/features/basket/ui/reminder-plan'

const storage = createMMKV({ id: 'basket-reminder' })
const KEY = 'scheduledIds'
const OLD_WEEKLY_KEY = 'scheduledId'
const MINUTE_KEY = 'minute'
const CHANNEL = 'friday'
const AHEAD = 2

export type ReminderState = 'unasked' | 'on' | 'denied'

// One shared value, so the card on Home and the card in Settings never disagree.
export const $reminder = atom<ReminderState | null>(null)

export async function reminderState(): Promise<ReminderState> {
  const perm = await Notifications.getPermissionsAsync()
  const state: ReminderState = !perm.granted ? (perm.canAskAgain ? 'unasked' : 'denied') : storage.getString(KEY) || storage.getString(OLD_WEEKLY_KEY) ? 'on' : 'unasked'
  $reminder.set(state)
  return state
}

// Called from a button the user pressed, after their first basket exists. Never at launch.
export async function enableFridayReminder(madeWeeks: ReadonlySet<string>, mayBook: () => boolean): Promise<ReminderState> {
  let perm = await Notifications.getPermissionsAsync()
  if (!perm.granted && perm.canAskAgain) perm = await Notifications.requestPermissionsAsync()
  // The permission dialog can stay open while the answer changes.
  if (!perm.granted || !mayBook()) return reminderState()
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL, {
      importance: AndroidImportance.DEFAULT,
      name: 'Friday basket',
    })
  }
  await scheduleFridayReminders(madeWeeks)
  $reminder.set('on')
  return 'on'
}

async function cancelScheduled() {
  const ids: string[] = JSON.parse(storage.getString(KEY) ?? '[]')
  const old = storage.getString(OLD_WEEKLY_KEY)
  if (old) ids.push(old)
  await Promise.all(ids.map((id) => Notifications.cancelScheduledNotificationAsync(id)))
  storage.remove(OLD_WEEKLY_KEY)
}

// A weekly repeat cannot skip a week, so the next Fridays are booked one by one and booked again whenever the app opens or a basket is made.
let queue: Promise<unknown> = Promise.resolve()
function serial(run: () => Promise<void>): Promise<void> {
  const next = queue.then(run, run)
  queue = next.catch(() => undefined)
  return next
}

export function scheduleFridayReminders(madeWeeks: ReadonlySet<string>): Promise<void> {
  return serial(async () => {
    await cancelScheduled()
    const minute = reminderMinute(storage.getString(MINUTE_KEY))
    storage.set(MINUTE_KEY, String(minute))
    const ids: string[] = []
    for (const at of fridayReminderTimes(Date.now(), madeWeeks, openWeek, AHEAD, minute)) {
      ids.push(
        await Notifications.scheduleNotificationAsync({
          content: {
            // Booked ahead, so it can fire anywhere: the words invite nothing.
            body: 'It is Friday. Open Stockpile to see your week.',
            data: { url: '/basket' },
            title: 'Your week in Stockpile',
          },
          trigger: { channelId: CHANNEL, date: at, type: Notifications.SchedulableTriggerInputTypes.DATE },
        }),
      )
    }
    storage.set(KEY, JSON.stringify(ids))
  })
}

// Buying is refused here: nothing booked may fire. The person's choice is kept, so the reminder returns with an allowed country.
export const cancelFridayReminders = () => serial(cancelScheduled)

export async function disableFridayReminder() {
  await serial(async () => {
    await cancelScheduled()
    storage.remove(KEY)
  })
  $reminder.set('unasked')
}

export function openNotificationSettings() {
  return Linking.openSettings()
}
