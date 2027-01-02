import { View } from 'react-native'

import { Chip, Notice } from '@/features/basket/ui/buttons'

// A wallet that signs and sends in one step can buy here and cannot sell here. It is said before the first approval, and the
// buy button waits for the tap.
export function SellConsent({ needed, agreed, onChange }: { needed: boolean; agreed: boolean; onChange: (on: boolean) => void }) {
  if (!needed) return null
  return (
    <View style={{ gap: 8 }}>
      <Notice title="Selling happens outside this app" tone="warn">Your wallet signs and sends in one step. You can buy with it here, and to sell you will need your wallet&apos;s own swap or another swap app.</Notice>
      <View style={{ flexDirection: 'row' }}>
        <Chip label="I understand" on={agreed} onPress={() => onChange(!agreed)} />
      </View>
    </View>
  )
}
