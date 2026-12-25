import { useState } from 'react'
import { View } from 'react-native'

import { Chip, Notice } from '@/features/basket/ui/buttons'
import { solText } from '@/features/basket/ui/fees'

// The person's agreement belongs to one quote: a new quote is a new object, so it starts unagreed.
export function useUnwrapAgreed(quote: unknown) {
  const [agreedFor, setAgreedFor] = useState<unknown>(null)
  return [quote != null && agreedFor === quote, (on: boolean) => setAgreedFor(on ? quote : null)] as const
}

// A swap that closes wrapped SOL the wallet already holds hands it back as plain SOL. Every review that would do so asks first (the engine refuses unwrapOk-less buys).
export function UnwrapConsent({ lamports, agreed, onChange, noun = 'purchase' }: { lamports: number; agreed: boolean; onChange: (on: boolean) => void; noun?: 'purchase' | 'sale' }) {
  if (!(lamports > 0)) return null
  return (
    <View style={{ gap: 8 }}>
      <Notice title="Wrapped SOL turns back into SOL" tone="warn">{`${solText(lamports)} of wrapped SOL in your wallet is closed by this ${noun} and comes back as normal SOL.`}</Notice>
      <View style={{ flexDirection: 'row' }}>
        <Chip label="I agree" on={agreed} onPress={() => onChange(!agreed)} />
      </View>
    </View>
  )
}
