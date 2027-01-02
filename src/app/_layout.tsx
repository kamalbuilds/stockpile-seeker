import { reminderAction } from '@/features/basket/util/buy-gate'
import { useBuyGate } from '@/features/basket/ui/use-buy-gate'
import '../global.css'

import Ionicons from '@expo/vector-icons/Ionicons'
import * as Notifications from 'expo-notifications'
import { router } from 'expo-router'
import { Tabs } from 'expo-router/js-tabs'
import { useEffect } from 'react'
import { useWindowDimensions } from 'react-native'
import { MONO } from '@/features/basket/ui/paper'
import { cancelFridayReminders } from '@/features/basket/ui/friday-reminder'
import { resumePending } from '@/features/basket/data-access/basket-orders'
import { AppProviders } from '@/features/core/data-access/app-providers'
import { resumeSells } from '@/features/sell/data-access/sell-orders'
import { resumeShelfBuys } from '@/features/shelf/util/buy'
import { useTheme } from '@/features/shell/data-access/use-theme'

export const unstable_settings = { initialRouteName: 'basket' }

// Mounted for the whole app, so a country that becomes refused cancels the booked reminders on any screen.
// Booking is the reminder card's job.
function ReminderGate() {
  const action = reminderAction(useBuyGate(), false)
  useEffect(() => {
    if (action === 'cancel') void cancelFridayReminders().catch(() => undefined)
  }, [action])
  return null
}

export default function Layout() {
  return (
    <AppProviders>
      <ReminderGate />
      <AppTabs />
    </AppProviders>
  )
}

const TABS = 5
const LONGEST_LABEL = 'Settings'.length

function AppTabs() {
  const { backgroundColor, mutedColor, ruleColor, tintColor } = useTheme()
  const { width } = useWindowDimensions()
  // Each tab keeps 5 dp of padding either side, and a mono letter is about 0.6 of its size wide.
  const labelSize = Math.max(9, Math.min(11, Math.floor((width / TABS - 10) / (LONGEST_LABEL * 0.6))))

  useEffect(() => {
    // Each runs alone: one failing store never stops the others from resuming.
    for (const resume of [resumePending, resumeShelfBuys, resumeSells]) void Promise.resolve().then(() => resume()).catch(() => undefined)
  }, [])

  // A tap on the Friday reminder opens the basket, whether the app was closed or running.
  useEffect(() => {
    const open = (response: Notifications.NotificationResponse | null) => {
      if (!response) return
      const url = response.notification.request.content.data?.url
      router.navigate(typeof url === 'string' && url.startsWith('/') ? url : '/basket')
    }
    open(Notifications.getLastNotificationResponse())
    const sub = Notifications.addNotificationResponseReceivedListener(open)
    return () => sub.remove()
  }, [])

  return (
    <Tabs
      screenOptions={{
        headerShown: false,
        sceneStyle: { backgroundColor },
        tabBarActiveTintColor: tintColor,
        tabBarAllowFontScaling: false,
        tabBarHideOnKeyboard: true,
        tabBarInactiveTintColor: mutedColor,
        tabBarLabelStyle: { fontFamily: MONO, fontSize: labelSize, fontWeight: '700' },
        tabBarStyle: {
          backgroundColor,
          borderTopColor: ruleColor,
        },
      }}
    >
      <Tabs.Screen
        name="basket"
        options={{
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons importantForAccessibility="no" color={color as string} name={focused ? 'receipt' : 'receipt-outline'} size={size} />
          ),
          tabBarAccessibilityLabel: 'Basket',
          title: 'Basket',
        }}
      />
      <Tabs.Screen
        name="scan"
        options={{
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons importantForAccessibility="no" color={color as string} name={focused ? 'scan' : 'scan-outline'} size={size} />
          ),
          tabBarAccessibilityLabel: 'Scan',
          title: 'Scan',
        }}
      />
      <Tabs.Screen
        name="shelf"
        options={{
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons importantForAccessibility="no" color={color as string} name={focused ? 'file-tray-stacked' : 'file-tray-stacked-outline'} size={size} />
          ),
          tabBarAccessibilityLabel: 'Shelf',
          title: 'Shelf',
        }}
      />
      <Tabs.Screen
        name="wallet"
        options={{
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons importantForAccessibility="no" color={color as string} name={focused ? 'wallet' : 'wallet-outline'} size={size} />
          ),
          tabBarAccessibilityLabel: 'Wallet',
          title: 'Wallet',
        }}
      />
      <Tabs.Screen
        name="tools"
        options={{
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons importantForAccessibility="no" color={color as string} name={focused ? 'construct' : 'construct-outline'} size={size} />
          ),
          href: null,
          title: 'Tools',
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          tabBarIcon: ({ color, focused, size }) => (
            <Ionicons importantForAccessibility="no" color={color as string} name={focused ? 'settings' : 'settings-outline'} size={size} />
          ),
          tabBarAccessibilityLabel: 'Settings',
          title: 'Settings',
        }}
      />
      <Tabs.Screen name="index" options={{ href: null }} />
    </Tabs>
  )
}
