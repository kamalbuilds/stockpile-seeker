import { CoinGeckoAttribution } from '@/features/shelf/ui/coingecko-attribution'
import { buyWords } from '@/features/basket/util/buy-gate'
import { useBuyGate } from '@/features/basket/ui/use-buy-gate'
import { router } from 'expo-router'
import { Linking, View } from 'react-native'

import { useOrders } from '@/features/basket/data-access/basket-orders'
import { Notice, InkButton, TextAction } from '@/features/basket/ui/buttons'
import { LEG_WORD, legShares, sharesText, solscanUrl } from '@/features/basket/ui/legs'
import { dayLabel, usdc } from '@/features/basket/ui/money'
import { fridayLabel } from '@/features/basket/ui/week-label'
import { displayName } from '@/features/basket/ui/names'
import { legWords } from '@/features/basket/ui/problems'
import { Label, Leader, Mono, Receipt, Serif, Stamp, usePaper } from '@/features/basket/ui/paper'
import { useSells } from '@/features/sell/data-access/sell-orders'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'

export function BasketFeatureHistory() {
  const p = usePaper()
  const words = buyWords(useBuyGate())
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
          <Notice title="No baskets yet" tone="ink">{words.historyEmpty}</Notice>
          {words.historyOpen ? <InkButton label={words.historyOpen} onPress={() => router.replace('/basket')} /> : null}
        </View>
      ) : null}
      {sorted.map((o) => {
        const bought = o.legs.filter((l) => l.status === 'confirmed')
        const paid = bought.reduce((s, l) => s + l.micros, 0)
        return (
          <Receipt key={o.id}>
            <Label>{fridayLabel(o.week)}</Label>
            <Mono style={{ fontSize: 13, color: p.mute }}>
              {bought.length} of {o.legs.length} bought, {usdc(paid)} of {usdc(o.legs.reduce((s, l) => s + l.micros, 0))}
            </Mono>
            {o.legs.map((l) => {
              const w = LEG_WORD[l.status]
              const shares = sharesText(legShares(l))
              return (
                <View key={l.assetId + l.signature} style={{ gap: 4 }}>
                  <Leader label={displayName(l.assetId, l.name)} sub={[shares, l.error ? legWords(l.error) : null].filter(Boolean).join('  ')} tone={w.tone} value={usdc(l.micros)} />
                  <View style={{ alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                    <Stamp text={w.text} tone={w.tone} />
                    {solscanUrl(l) ? <TextAction label="View on Solscan" onPress={() => void Linking.openURL(solscanUrl(l)!)} /> : null}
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
                  sub={[sharesText(legShares(l)), l.error ? legWords(l.error) : null].filter(Boolean).join('  ')}
                  tone={LEG_WORD[l.status].tone}
                  value={'about ' + usdc(l.micros)}
                />
                <View style={{ alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                  <Stamp text={sold ? 'SOLD' : pending ? 'CONFIRMING' : 'NOT SOLD'} tone={LEG_WORD[l.status].tone} />
                  {solscanUrl(l) ? <TextAction label="View on Solscan" onPress={() => void Linking.openURL(solscanUrl(l)!)} /> : null}
                </View>
              </View>
            )
          })}
        </Receipt>
      ))}
      <CoinGeckoAttribution what="Company names and logos" />
    </ShellUiPage>
  )
}
