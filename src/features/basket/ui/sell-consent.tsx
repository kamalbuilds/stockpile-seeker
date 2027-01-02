import { View } from 'react-native'

import { Chip, Notice } from '@/features/basket/ui/buttons'
import { sellWarning, type WalletMode } from '@/features/basket/util/buy-gate'

export function SellConsent({ mode, agreed, onChange }: { mode: WalletMode | null | undefined; agreed: boolean; onChange: (on: boolean) => void }) {
  const warning = sellWarning(mode)
  if (!warning) return null
  return (
    <View style={{ gap: 8 }}>
      <Notice title={warning.title} tone="warn">{warning.body}</Notice>
      <View style={{ flexDirection: 'row' }}>
        <Chip label="I understand" on={agreed} onPress={() => onChange(!agreed)} />
      </View>
    </View>
  )
}
