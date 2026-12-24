import { useState } from 'react'
import { Linking, View } from 'react-native'
import { useMobileWallet } from '@wallet-ui/react-native-kit'

import { orderStore, resumePending, type Order, type OrderLeg } from '@/features/basket/data-access/basket-orders'
import { useSpend } from '@/features/basket/data-access/spend-store'
import { WindowNotice } from '@/features/basket/ui/approval-window'
import { InkButton, LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { LEG_WORD, legShares, sharesText } from '@/features/basket/ui/legs'
import { usdc } from '@/features/basket/ui/money'
import { displayName } from '@/features/basket/ui/names'
import { Label, Leader, Mono, Receipt, Rule, Serif, Stamp, usePaper } from '@/features/basket/ui/paper'
import { buyProblem, declined, needsNewQuote } from '@/features/basket/ui/problems'
import { isUnknown, UnknownLeg } from '@/features/basket/ui/unknown-leg'
import { INDEX_LEG } from '@/features/basket/util/basket'
import { BasketError, isFeeRise, quoteRetry, retryLegs } from '@/features/basket/util/buy-basket'
import { canRetry, dropOrder, inFlight, isPending } from '@/features/basket/util/order'
import { shelfApi, type BasketLeg } from '@/features/shelf/data-access/shelf-api'
import { formatError } from '@/features/wallet/util/format-error'

// This period's basket as it really stands on chain. Each leg shows its own result: bought, still confirming, or failed and retryable.
// A leg that is confirming or bought has no buy button, so it can never be bought twice.
// What a retry would buy now: the fresh price of each leg the retry covers, shown before the wallet opens.
interface Look {
  order: Order
  legs: OrderLeg[]
  prices: Map<string, BasketLeg>
  note?: string
}

export function OrderReceipt({ orders, onDropped }: { orders: Order[]; onDropped: () => void }) {
  const p = usePaper()
  const wallet = useMobileWallet()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ title: string; message: string; again: Order | null } | null>(null)
  const [look, setLook] = useState<Look | null>(null)
  const never = useSpend().never
  const [until, setUntil] = useState<number | null>(null)
  const rows = orders.flatMap((o) => o.legs.map((l) => ({ l, o })))
  const bought = rows.filter((r) => r.l.status === 'confirmed')
  const pending = rows.filter((r) => isPending(r.l))
  const unknown = rows.filter((r) => isUnknown(r.l))
  const retryable = rows.filter((r) => canRetry(r.l) && !inFlight(r.l))
  const total = rows.reduce((s, r) => s + r.l.micros, 0)
  const paid = bought.reduce((s, r) => s + r.l.micros, 0)
  // Every planned stock is a row on the order, so a basket is whole only when every row is bought.
  const headline = rows.length > 0 && bought.length === rows.length ? 'Bought and in your wallet.' : `${bought.length} of ${rows.length} bought`
  const state = unknown.length ? 'We could not confirm every purchase. ' : pending.length ? 'Confirming on Solana. ' : ''

  const legsToRetry = (order: Order) => order.legs.filter((l) => canRetry(l) && !inFlight(l) && !never.includes(l.assetId))

  function fail(e: unknown, order: Order) {
    const pr = buyProblem(e, 'Retry did not start')
    setError({ again: pr.next === 'again' ? order : null, message: pr.text ?? (e instanceof BasketError ? e.message : formatError(e)), title: pr.title })
  }

  async function review(order: Order, note?: string) {
    try {
      setError(null)
      setBusy(order.id)
      if (!wallet.account) await wallet.connect()
      const legs = legsToRetry(order)
      if (!legs.length) throw new BasketError('Nothing to retry in this basket.')
      const companies = legs.filter((l) => l.assetId !== INDEX_LEG)
      const index = legs.find((l) => l.assetId === INDEX_LEG)
      const res = await shelfApi.basket(companies.map((l) => l.assetId), companies.map((l) => l.micros), index?.micros)
      const prices = new Map(res.legs.map((l) => [l.id, l]))
      if (res.index) prices.set(INDEX_LEG, res.index)
      setLook({ legs, note, order, prices })
    } catch (e) {
      setLook(null)
      fail(e, order)
    } finally {
      setBusy(null)
    }
  }

  async function retry(order: Order) {
    try {
      setError(null)
      setBusy(order.id)
      if (!wallet.account) await wallet.connect()
      const quoted = await quoteRetry(order, legsToRetry(order).map((l) => l.assetId), wallet)
      await retryLegs(order.id, wallet, quoted, { onWindow: (w) => setUntil(w.expiresAt) })
      setLook(null)
    } catch (e) {
      if (isFeeRise(e)) return void review(order, 'Fees changed. Check the new numbers, then approve.')
      if (needsNewQuote(e)) return void review(order, 'That quote was out of date. This is a new one. Check it, then approve.')
      if (declined(e)) {
        setLook(null)
        // An order where no leg reached the wallet is removed; one with other legs stays and only this retry is dropped.
        try {
          dropOrder(orderStore, order.id)
          onDropped()
        } catch {
          fail(e, order)
        }
        return
      }
      fail(e, order)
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

  const retryOrders = orders.filter((o) => legsToRetry(o).length > 0)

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
      {error ? (
        <View style={{ gap: 8 }}>
          <Notice title={error.title} tone="bad">{error.message}</Notice>
          {error.again ? <LineButton label="Try again" onPress={() => void review(error.again as Order)} /> : null}
        </View>
      ) : null}
      {busy !== null && busy !== 'check' && until && look ? <WindowNotice noun="purchase" onAgain={() => void review(look.order, 'Check the numbers again, then approve.')} until={until} /> : null}
      {look ? (
        <Receipt torn={false}>
          <Label>Retry at current prices</Label>
          {look.note ? <Notice title={look.note} tone="ink" /> : null}
          {look.legs.map((l) => {
            const s = look.prices.get(l.assetId)
            const off = !s || !s.buyable
            const shares = !off && s.price ? l.micros / 1e6 / s.price : null
            const bits = [
              off ? (s?.reason ?? 'No live quote for this company right now') : null,
              shares !== null ? '~' + shares.toLocaleString(undefined, { maximumFractionDigits: shares < 1 ? 4 : 2 }) + ' shares' : null,
              !off && typeof s.priceImpactPct === 'number' ? 'price impact ' + s.priceImpactPct.toFixed(2) + '%' : null,
              !off && typeof s.roundTripPct === 'number' ? 'round trip ' + s.roundTripPct.toFixed(1) + '%' : null,
            ].filter(Boolean)
            return <Leader key={l.assetId} label={displayName(l.assetId, l.name)} sub={bits.join('. ')} tone={off ? 'warn' : undefined} value={usdc(l.micros)} />
          })}
        </Receipt>
      ) : null}

      {retryOrders.map((o) => {
        const n = legsToRetry(o).length
        if (look?.order.id === o.id) {
          const none = look.legs.every((l) => !look.prices.get(l.assetId)?.buyable)
          return (
            <View key={o.id} style={{ gap: 10 }}>
              <InkButton busy={busy === o.id} disabled={busy !== null || none} hint="Opens your wallet to approve the retry" label="Approve and retry" onPress={() => void retry(o)} />
              <LineButton disabled={busy !== null} label="Back" onPress={() => setLook(null)} />
            </View>
          )
        }
        return <InkButton key={o.id} busy={busy === o.id} disabled={busy !== null} label={`Review retry of ${n} leg${n > 1 ? 's' : ''}`} onPress={() => void review(o)} />
      })}
      {pending.length > unknown.length ? <LineButton disabled={busy !== null} label="Check again" onPress={() => void check()} /> : null}
      {retryable.length === 0 && pending.length === 0 && bought.length > 0 ? <Mono style={{ color: p.mute, fontSize: 12 }}>In your wallet now.</Mono> : null}
    </View>
  )
}
