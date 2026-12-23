import { getLocales } from 'expo-localization'
import { View } from 'react-native'

import { Chip } from '@/features/basket/ui/buttons'
import { CURRENCIES } from '@/features/basket/util/statement'

// One spending currency for everything you record. The phone's own currency comes first.
export function CurrencyPicker({ value, onPick }: { value: string | null; onPick: (code: string) => void }) {
  const own = getLocales()[0]?.currencyCode
  const first = own && (CURRENCIES as readonly string[]).includes(own) ? own : null
  const list = first ? [first, ...CURRENCIES.filter((c) => c !== first)] : [...CURRENCIES]
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {list.map((c) => (
        <Chip key={c} label={c} on={value === c} onPress={() => onPick(c)} />
      ))}
    </View>
  )
}
