import { Switch, View } from 'react-native'

import { Label, Mono, Receipt, usePaper } from '@/features/basket/ui/paper'

import { setUsageOff, useUsageOff } from '../data-access/usage-store'

export function UsageCard() {
  const p = usePaper()
  const off = useUsageOff()
  return (
    <Receipt>
      <Label>Usage counts</Label>
      <View style={{ alignItems: 'center', flexDirection: 'row', gap: 12 }}>
        <Mono style={{ flex: 1, fontSize: 16, fontWeight: '700' }}>{off ? 'Off. Nothing is sent.' : 'On'}</Mono>
        <Switch accessibilityLabel="Send usage counts" onValueChange={(on) => setUsageOff(!on)} trackColor={{ false: p.rule, true: p.good }} value={!off} />
      </View>
      <Mono style={{ color: p.mute, fontSize: 12, lineHeight: 18 }}>
        Stockpile counts a few steps, such as your first scan, a Friday basket bought or a tap on share, under a random number for this install. Never your wallet, amounts, products, statements or location.
      </Mono>
    </Receipt>
  )
}
