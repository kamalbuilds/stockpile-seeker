import { Stack } from 'expo-router/stack'

import { useTheme } from '@/features/shell/data-access/use-theme'
import { ShellUiHeaderTitle } from '@/features/shell/ui/shell-ui-page-header'

export default function BasketLayout() {
  const { foregroundColor, navigationHeaderOptions, tintColor } = useTheme()

  return (
    <Stack screenOptions={{ gestureEnabled: true, ...navigationHeaderOptions }}>
      <Stack.Screen
        name="index"
        options={{
          headerTitle: () => <ShellUiHeaderTitle foregroundColor={foregroundColor} icon="receipt-outline" tintColor={tintColor} title="Friday basket" />,
          title: 'Basket',
        }}
      />
      <Stack.Screen name="spend" options={{ title: 'What you spend on' }} />
      <Stack.Screen name="statement" options={{ title: 'Paste a statement' }} />
      <Stack.Screen name="history" options={{ title: 'Past Fridays' }} />
    </Stack>
  )
}
