import { useState } from 'react'
import { TextInput, View } from 'react-native'

import { Chip, InkButton, LineButton } from '@/features/basket/ui/buttons'
import { useDraft } from '@/features/basket/ui/draft'
import { spendMoney, toCents } from '@/features/basket/ui/money'
import { Mono, MONO, usePaper } from '@/features/basket/ui/paper'

export type Cadence = 'week' | 'month' | 'once'

// Amount in the user's one spending currency. Cadence chips only when the caller offers them.
export function AmountForm({
  title,
  draftKey,
  currency,
  cadences,
  action,
  onSave,
  onCancel,
}: {
  title: string
  draftKey: string
  currency: string
  cadences: Cadence[]
  action: string
  onSave: (cents: number, every: Cadence) => void
  onCancel?: () => void
}) {
  const p = usePaper()
  const [text, setText, clearText] = useDraft('amount:' + draftKey)
  const [every, setEvery] = useState<Cadence>(cadences[0])
  const cents = toCents(text)
  const label: Record<Cadence, string> = { month: 'Every month', once: 'Once', week: 'Every week' }
  return (
    <View style={{ gap: 12 }}>
      <Mono style={{ fontSize: 16, fontWeight: '800' }}>{title}</Mono>
      <View style={{ alignItems: 'center', flexDirection: 'row', gap: 8 }}>
        <Mono style={{ color: p.mute, fontSize: 16 }}>{currency}</Mono>
        <TextInput
          accessibilityLabel={`Amount in ${currency}`}
          autoFocus
          inputMode="decimal"
          onChangeText={setText}
          placeholder="0.00"
          placeholderTextColor={p.mute}
          style={{ borderColor: p.rule, borderRadius: 10, borderWidth: 1, color: p.ink, flex: 1, fontFamily: MONO, fontSize: 22, minHeight: 52, paddingHorizontal: 12 }}
          value={text}
        />
      </View>
      {cadences.length > 1 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {cadences.map((c) => (
            <Chip key={c} label={label[c]} on={every === c} onPress={() => setEvery(c)} />
          ))}
        </View>
      ) : null}
      {text && cents === null ? <Mono style={{ color: p.bad, fontSize: 13 }}>Enter an amount above zero, like 12.50.</Mono> : null}
      <InkButton
        disabled={cents === null}
        label={cents === null ? action : `${action} ${spendMoney(cents, currency)}`}
        onPress={() => {
          if (cents === null) return
          clearText()
          onSave(cents, every)
        }}
      />
      {onCancel ? (
        <LineButton
          label="Cancel"
          onPress={() => {
            clearText()
            onCancel()
          }}
        />
      ) : null}
    </View>
  )
}
