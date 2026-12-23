import { router } from 'expo-router'
import { Linking, View } from 'react-native'

import { useOrders, type Order } from '@/features/basket/data-access/basket-orders'
import { Notice, InkButton, TextAction } from '@/features/basket/ui/buttons'
import { LEG_WORD, legShares, sharesText } from '@/features/basket/ui/legs'
import { dayLabel, usdc } from '@/features/basket/ui/money'
import { displayName } from '@/features/basket/ui/names'
import { Label, Leader, Mono, Receipt, Serif, Stamp, usePaper } from '@/features/basket/ui/paper'
import { useSells } from '@/features/sell/data-access/sell-orders'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'

function weekTitle(order: Order) {
  const [y, m, d] = order.week.split('-').map(Number)
  return dayLabel(new Date(y, m - 1, d).getTime())
}

export function BasketFeatureHistory() {
  const p = usePaper()
  const orders = useOrders()
  const sorted = [...orders].sort((a, b) => b.createdAt - a.createdAt)
  const sells = [...useSells()].sort((a, b) => b.createdAt - a.createdAt)

  return (
    <ShellUiPage>
      <Serif accessibilityRole="header" style={{ fontSize: 28, fontWeight: '700' }}>
        Past Fridays
      </Serif>
      {sorted.length === 0 ? (
        <View style={{ gap: 12 }}>
          <Notice title="No baskets yet" tone="ink">Your first approved basket shows up here, one receipt per Friday.</Notice>
          <InkButton label="Open this week's basket" onPress={() => router.replace('/basket')} />
        </View>
      ) : null}
      {sorted.map((o) => {
        const bought = o.legs.filter((l) => l.status === 'confirmed')
        const paid = bought.reduce((s, l) => s + l.micros, 0)
        return (
          <Receipt key={o.id}>
            <Label>Friday {weekTitle(o)}</Label>
            <Mono style={{ fontSize: 13, color: p.mute }}>
              {bought.length} of {o.legs.length} bought, {usdc(paid)} of {usdc(o.legs.reduce((s, l) => s + l.micros, 0))}
            </Mono>
            {o.legs.map((l) => {
              const w = LEG_WORD[l.status]
              const shares = sharesText(legShares(l))
              return (
                <View key={l.assetId + l.signature} style={{ gap: 4 }}>
                  <Leader label={displayName(l.assetId, l.name)} sub={[shares, l.error && l.status !== 'confirmed' ? l.error : null].filter(Boolean).join('  ')} tone={w.tone} value={usdc(l.micros)} />
                  <View style={{ alignItems: 'center', flexDirection: 'row', gap: 12 }}>
                    <Stamp text={w.text} tone={w.tone} />
                    {l.signature ? <TextAction label="View on Solscan" onPress={() => void Linking.openURL('https://solscan.io/tx/' + l.signature)} /> : null}
                  </View>
                </View>
              )
            })}
          </Receipt>
        )
      })}
      {sells.length ? (
        <Serif accessibilityRole="header" style={{ fontSize: 24, fontWeight: '700' }}>
          Sales
        </Serif>
      ) : null}
      {sells.map((o) => (
        <Receipt key={o.id}>
          <Label>{dayLabel(o.createdAt)}</Label>
          {o.legs.map((l) => {
            const sold = l.status === 'confirmed'
            const pending = l.status === 'signed' || l.status === 'sent'
            return (
              <View key={l.mint + l.signature} style={{ gap: 4 }}>
                <Leader
                  label={l.name}
                  sub={[sharesText(legShares(l)), sold ? null : l.error].filter(Boolean).join('  ')}
                  tone={LEG_WORD[l.status].tone}
                  value={'about ' + usdc(l.micros)}
                />
                <View style={{ alignItems: 'center', flexDirection: 'row', gap: 12 }}>
                  <Stamp text={sold ? 'SOLD' : pending ? 'CONFIRMING' : 'NOT SOLD'} tone={LEG_WORD[l.status].tone} />
                  {l.signature ? <TextAction label="View on Solscan" onPress={() => void Linking.openURL('https://solscan.io/tx/' + l.signature)} /> : null}
                </View>
              </View>
            )
          })}
        </Receipt>
      ))}
    </ShellUiPage>
  )
}
