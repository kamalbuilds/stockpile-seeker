import '../global.css'

import Ionicons from '@expo/vector-icons/Ionicons'
import * as Notifications from 'expo-notifications'
import { router } from 'expo-router'
import { Tabs } from 'expo-router/js-tabs'
import { useEffect } from 'react'
import { MONO } from '@/features/basket/ui/paper'
import { resumePending } from '@/features/basket/data-access/basket-orders'
import { AppProviders } from '@/features/core/data-access/app-providers'
import { resumeSells } from '@/features/sell/data-access/sell-orders'
import { resumeShelfBuys } from '@/features/shelf/util/buy'
import { useTheme } from '@/features/shell/data-access/use-theme'

export const unstable_settings = { initialRouteName: 'basket' }

export default function Layout() {
  return (
    <AppProviders>
      <AppTabs />
    </AppProviders>
  )
}

function AppTabs() {
  const { backgroundColor, mutedColor, ruleColor, tintColor } = useTheme()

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
        tabBarLabelStyle: { fontFamily: MONO, fontSize: 11, fontWeight: '700' },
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
      <Tabs.Screen name="sell" options={{ href: null }} />
      <Tabs.Screen name="index" options={{ href: null }} />
    </Tabs>
  )
}
