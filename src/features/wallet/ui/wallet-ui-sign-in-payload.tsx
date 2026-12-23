import type { SignInPayload } from '@wallet-ui/react-native-kit'
import { Text, View } from 'react-native'

export function WalletUiSignInPayload({ data, label }: { data: SignInPayload; label: string }) {
  return (
    <View className="gap-2 rounded-md border border-border bg-surface p-3">
      <Text className="text-sm font-semibold text-foreground">{label}</Text>
      <Text className="font-mono text-xs leading-5 text-muted" selectable>
        {JSON.stringify(data, null, 2)}
      </Text>
    </View>
  )
}
