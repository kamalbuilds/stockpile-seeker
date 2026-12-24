import { useState } from 'react'
import { Linking, View } from 'react-native'
import { useMobileWallet } from '@wallet-ui/react-native-kit'

import { orderStore, resumePending, type Order } from '@/features/basket/data-access/basket-orders'
import { WindowNotice } from '@/features/basket/ui/approval-window'
import { InkButton, LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { LEG_WORD, legShares, sharesText } from '@/features/basket/ui/legs'
import { usdc } from '@/features/basket/ui/money'
import { displayName } from '@/features/basket/ui/names'
import { Label, Leader, Mono, Receipt, Rule, Serif, Stamp, usePaper } from '@/features/basket/ui/paper'
import { isUnknown, UnknownLeg } from '@/features/basket/ui/unknown-leg'
import { BasketError, retryLegs } from '@/features/basket/util/buy-basket'
import { canRetry, isPending } from '@/features/basket/util/order'
import { formatError } from '@/features/wallet/util/format-error'

// This period's basket as it really stands on chain. Each leg shows its own result: bought, still confirming, or failed and retryable.
// A leg that is confirming or bought has no buy button, so it can never be bought twice.
export function OrderReceipt({ orders }: { orders: Order[] }) {
  const p = usePaper()
  const wallet = useMobileWallet()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [until, setUntil] = useState<number | null>(null)
  const rows = orders.flatMap((o) => o.legs.map((l) => ({ l, o })))
  const bought = rows.filter((r) => r.l.status === 'confirmed')
  const pending = rows.filter((r) => isPending(r.l))
  const unknown = rows.filter((r) => isUnknown(r.l))
  const retryable = rows.filter((r) => canRetry(r.l))
  const total = rows.reduce((s, r) => s + r.l.micros, 0)
  const paid = bought.reduce((s, r) => s + r.l.micros, 0)
  // Every planned stock is a row on the order, so a basket is whole only when every row is bought.
  const headline = rows.length > 0 && bought.length === rows.length ? 'Bought and in your wallet.' : `${bought.length} of ${rows.length} bought`
  const state = unknown.length ? 'We could not confirm every purchase. ' : pending.length ? 'Confirming on Solana. ' : ''

  async function retry(order: Order) {
    try {
      setError(null)
      setBusy(order.id)
      if (!wallet.account) await wallet.connect()
      await retryLegs(order.id, wallet, { onWindow: (w) => setUntil(w.expiresAt) })
    } catch (e) {
      setError(e instanceof BasketError ? e.message : formatError(e))
    } finally {
      setUntil(null)
      setBusy(null)
    }
  }

  async function check() {
    setBusy('check')
    await resumePending().catch(() => undefined)
    setBusy(null)
  }

  const retryOrders = orders.filter((o) => o.legs.some(canRetry))

  return (
    <View style={{ gap: 14 }}>
      <Receipt>
        <Label>This Friday&apos;s basket</Label>
        <Serif accessibilityRole="header" style={{ fontSize: 30, fontWeight: '700' }}>{headline}</Serif>
        <Mono style={{ color: p.mute, fontSize: 13 }}>{`${state}${usdc(paid)} of ${usdc(total)} bought`}</Mono>
        <Rule />
        {rows.map(({ l }) => {
          const w = isUnknown(l) ? { text: 'NOT CONFIRMED', tone: 'warn' as const } : LEG_WORD[l.status]
          const shares = sharesText(legShares(l))
          return (
            <View key={l.assetId + l.signature + l.attempt} style={{ gap: 4 }}>
              <Leader label={displayName(l.assetId, l.name)} sub={[shares, l.error].filter(Boolean).join('. ')} tone={w.tone} value={usdc(l.micros)} />
              <View style={{ alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                <Stamp text={w.text} tone={w.tone} />
                {l.signature ? <TextAction label={'View ' + displayName(l.assetId, l.name) + ' on Solscan'} onPress={() => void Linking.openURL('https://solscan.io/tx/' + l.signature)} /> : null}
              </View>
            </View>
          )
        })}
      </Receipt>

      {unknown.map(({ l, o }) => (
        <UnknownLeg key={o.id + l.assetId} leg={l} noun="purchase" orderId={o.id} store={orderStore} />
      ))}
      {rows
        .filter((r) => r.l.status === 'confirmed' && r.l.error)
        .map((r) => (
          <Notice key={r.l.assetId + r.l.signature} title={`Check your wallet for ${displayName(r.l.assetId, r.l.name)}`} tone="warn">
            {r.l.error as string}
          </Notice>
        ))}
      {bought.length > 0 && bought.length < rows.length ? <Notice title="Part of the basket went through" tone="warn">Bought legs stay in your wallet and are never bought again. Only legs that failed or expired can be retried.</Notice> : null}
      {pending.length > unknown.length ? <Notice title="Waiting on the network" tone="ink">A sent purchase is not bought until Solana confirms it. This updates by itself. You can close the app.</Notice> : null}
      {error ? <Notice title="Retry did not start" tone="bad">{error}</Notice> : null}
      {busy !== null && busy !== 'check' && until ? <WindowNotice noun="purchase" onAgain={() => { setBusy(null); setUntil(null) }} until={until} /> : null}

      {retryOrders.map((o) => {
        const n = o.legs.filter(canRetry).length
        return <InkButton key={o.id} busy={busy === o.id} disabled={busy !== null} label={`Retry ${n} failed leg${n > 1 ? 's' : ''}`} onPress={() => void retry(o)} />
      })}
      {pending.length > unknown.length ? <LineButton disabled={busy !== null} label="Check again" onPress={() => void check()} /> : null}
      {retryable.length === 0 && pending.length === 0 && bought.length > 0 ? <Mono style={{ color: p.mute, fontSize: 12 }}>In your wallet now.</Mono> : null}
    </View>
  )
}
