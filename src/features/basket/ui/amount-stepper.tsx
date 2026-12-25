import { View } from 'react-native'

import { LineButton } from '@/features/basket/ui/buttons'
import { Mono } from '@/features/basket/ui/paper'

// The amount sits above its two buttons so no font size or screen width can squeeze it between them.
export function AmountStepper({ dollars, onChange }: { dollars: number; onChange: (n: number) => void }) {
  return (
    <View style={{ gap: 10 }}>
      <Mono accessibilityLabel={`${dollars} dollars a week`} style={{ fontSize: 28, fontWeight: '800', textAlign: 'center' }}>${dollars}</Mono>
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View style={{ flex: 1 }}>
          <LineButton disabled={dollars <= 1} label="Less" onPress={() => onChange(dollars - 1)} />
        </View>
        <View style={{ flex: 1 }}>
          <LineButton disabled={dollars >= 100} label="More" onPress={() => onChange(dollars + 1)} />
        </View>
      </View>
    </View>
  )
}
