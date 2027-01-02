import { View } from 'react-native'

import { LineButton, Notice } from '@/features/basket/ui/buttons'
import type { Gate } from '@/features/basket/util/buy-gate'

// While nothing clear has been heard about the country: it is being asked, or the person can ask again.
export function CountryCheck({ gate }: { gate: Extract<Gate, { state: 'unknown' }> }) {
  if (gate.checking)
    return (
      <Notice title="Checking your country" tone="ink">
        Buying shows here once it is checked.
      </Notice>
    )
  return (
    <View style={{ gap: 8 }}>
      <Notice title="Not checked yet" tone="ink">
        Your country could not be checked. Check your connection.
      </Notice>
      {gate.again ? <LineButton label="Check again" onPress={gate.again} /> : null}
    </View>
  )
}
