import { Switch, View } from 'react-native'

import { Label, Mono, Receipt, usePaper } from '@/features/basket/ui/paper'

import { setUsageOn, useUsageOn } from '../data-access/usage-store'

export function UsageCard() {
  const p = usePaper()
  const on = useUsageOn()
  return (
    <Receipt>
      <Label>Usage counts</Label>
      <View style={{ alignItems: 'center', flexDirection: 'row', gap: 12 }}>
        <Mono style={{ flex: 1, fontSize: 16, fontWeight: '700' }}>{on ? 'On' : 'Off. Nothing is sent.'}</Mono>
        <Switch accessibilityLabel="Send usage counts" onValueChange={setUsageOn} trackColor={{ false: p.rule, true: p.good }} value={on} />
      </View>
      <Mono style={{ color: p.mute, fontSize: 12, lineHeight: 18 }}>
        When on, Stockpile counts a few steps, such as a scan, a Friday basket bought or a tap on share, under a random number. Never your wallet, amounts, products, statements or location. Switching off deletes what was sent; without a connection, that happens the next time you open the app.
      </Mono>
    </Receipt>
  )
}
