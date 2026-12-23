import { Stack } from 'expo-router/stack'

import { useTheme } from '@/features/shell/data-access/use-theme'

export default function SellLayout() {
  const { navigationHeaderOptions } = useTheme()

  return (
    <Stack screenOptions={{ gestureEnabled: true, ...navigationHeaderOptions }}>
      <Stack.Screen name="[mint]" options={{ title: 'Sell' }} />
    </Stack>
  )
}
