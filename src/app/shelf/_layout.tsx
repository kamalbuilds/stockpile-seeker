import { Stack } from 'expo-router/stack'

import { useTheme } from '@/features/shell/data-access/use-theme'
import { ShellUiHeaderTitle } from '@/features/shell/ui/shell-ui-page-header'

export default function ShelfLayout() {
  const { foregroundColor, navigationHeaderOptions, tintColor } = useTheme()

  return (
    <Stack screenOptions={{ gestureEnabled: true, ...navigationHeaderOptions }}>
      <Stack.Screen
        name="index"
        options={{
          headerTitle: () => <ShellUiHeaderTitle foregroundColor={foregroundColor} icon="file-tray-stacked-outline" tintColor={tintColor} title="My shelf" />,
          title: 'My shelf',
        }}
      />
      <Stack.Screen name="sell/[mint]" options={{ title: 'Sell' }} />
    </Stack>
  )
}
