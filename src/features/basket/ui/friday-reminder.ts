import * as Notifications from 'expo-notifications'
import { AndroidImportance } from 'expo-notifications'
import { atom } from 'nanostores'
import { Linking, Platform } from 'react-native'
import { createMMKV } from 'react-native-mmkv'

const storage = createMMKV({ id: 'basket-reminder' })
const KEY = 'scheduledId'
const CHANNEL = 'friday'
const FRIDAY = 6
const HOUR = 17

export type ReminderState = 'unasked' | 'on' | 'denied'

// One shared value, so the card on Home and the card in Settings never disagree.
export const $reminder = atom<ReminderState | null>(null)

export async function reminderState(): Promise<ReminderState> {
  const perm = await Notifications.getPermissionsAsync()
  const state: ReminderState = !perm.granted ? (perm.canAskAgain ? 'unasked' : 'denied') : storage.getString(KEY) ? 'on' : 'unasked'
  $reminder.set(state)
  return state
}

// Called from a button the user pressed, after their first basket exists. Never at launch.
export async function enableFridayReminder(): Promise<ReminderState> {
  let perm = await Notifications.getPermissionsAsync()
  if (!perm.granted && perm.canAskAgain) perm = await Notifications.requestPermissionsAsync()
  if (!perm.granted) return reminderState()
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL, {
      importance: AndroidImportance.DEFAULT,
      name: 'Friday basket',
    })
  }
  const old = storage.getString(KEY)
  if (old) await Notifications.cancelScheduledNotificationAsync(old)
  const id = await Notifications.scheduleNotificationAsync({
    content: {
      body: 'This week\'s basket is ready. One approval buys a little stock in what you spent on.',
      data: { url: '/basket' },
      title: 'Your Friday basket is open',
    },
    trigger: {
      channelId: CHANNEL,
      hour: HOUR,
      minute: 0,
      type: Notifications.SchedulableTriggerInputTypes.WEEKLY,
      weekday: FRIDAY,
    },
  })
  storage.set(KEY, id)
  $reminder.set('on')
  return 'on'
}

export async function disableFridayReminder() {
  const id = storage.getString(KEY)
  if (id) await Notifications.cancelScheduledNotificationAsync(id)
  storage.remove(KEY)
  $reminder.set('unasked')
}

export function openNotificationSettings() {
  return Linking.openSettings()
}
