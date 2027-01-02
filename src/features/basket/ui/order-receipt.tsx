import { IssuerDocs } from '@/features/basket/ui/issuer-docs'
import { buyWords, sellHeld } from '@/features/basket/util/buy-gate'
import { useBuyGate } from '@/features/basket/ui/use-buy-gate'
import { useState } from 'react'
import { Linking, View } from 'react-native'
import { useMobileWallet } from '@wallet-ui/react-native-kit'

import { orderStore, resumePending, type Order } from '@/features/basket/data-access/basket-orders'
import { useSpend } from '@/features/basket/data-access/spend-store'
import { WindowNotice } from '@/features/basket/ui/approval-window'
import { InkButton, LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { CheckProgress } from '@/features/basket/ui/check-progress'
import { checkLabel } from '@/features/basket/ui/check-words'
import { LEG_WORD, legShares, sharesText, solscanUrl } from '@/features/basket/ui/legs'
import { usdc } from '@/features/basket/ui/money'
import { displayName } from '@/features/basket/ui/names'
import { Label, Leader, Mono, Receipt, Rule, Serif, Stamp, usePaper } from '@/features/basket/ui/paper'
import { buyProblem, declined, legWords, needsNewQuote } from '@/features/basket/ui/problems'
import { RetryReview, shortOf } from '@/features/basket/ui/retry-review'
import { SellConsent } from '@/features/basket/ui/sell-consent'
import { UnwrapConsent, useUnwrapAgreed } from '@/features/basket/ui/unwrap-consent'
import { UpdateNeeded, useUpdateNeeded } from '@/features/basket/ui/update-needed'
import { useWalletChange } from '@/features/basket/ui/use-wallet-change'
import { isUnknown, UnknownLeg } from '@/features/basket/ui/unknown-leg'
import { BasketError, isFeeRise, quoteRetry, retryLegs, type LegProgress, type QuotedRetry } from '@/features/basket/util/buy-basket'
import { canRetry, dropOrder, inFlight, isPending } from '@/features/basket/util/order'
import { sentences } from '@/features/shell/util/sentences'
import { formatError } from '@/features/wallet/util/format-error'

// The review of a retry: the one quote the approval is given. retryLegs only ever gets this object, never one made in the same tap.
interface Look {
  order: Order
  quote: QuotedRetry
  note?: string
}

// This period's basket as it really stands on chain. Each leg shows its own result: bought, still confirming, or failed and retryable.
// A leg that is confirming or bought has no buy button, so it can never be bought twice.
export function OrderReceipt({ orders, onDropped }: { orders: Order[]; onDropped: () => void }) {
  const p = usePaper()
  const wallet = useMobileWallet()
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<{ title: string; message: string; again: Order | null } | null>(null)
  const [look, setLook] = useState<Look | null>(null)
  const never = useSpend().never
  const [agreed, setAgreed] = useUnwrapAgreed(look?.quote ?? null)
  const [sellAgreed, setSellAgreed] = useUnwrapAgreed(look?.quote ?? null)
  const [until, setUntil] = useState<number | null>(null)
  const [signing, setSigning] = useState(false)
  const [checking, setChecking] = useState<LegProgress | null>(null)
  // "Not the wallet this basket was made for" and a retry priced for the old wallet must go when the wallet does.
  useWalletChange(wallet.account?.address, () => {
    setError(null)
    setLook(null)
  })
  const rows = orders.flatMap((o) => o.legs.map((l) => ({ l, o })))
  const bought = rows.filter((r) => r.l.status === 'confirmed')
  const pending = rows.filter((r) => isPending(r.l))
  const unknown = rows.filter((r) => isUnknown(r.l))
  const gate = useBuyGate()
  const update = useUpdateNeeded()
  const words = buyWords(gate)
  const retryable = rows.filter((r) => canRetry(r.l) && !inFlight(r.l))
  const total = rows.reduce((s, r) => s + r.l.micros, 0)
  const paid = bought.reduce((s, r) => s + r.l.micros, 0)
  // Every planned stock is a row on the order, so a basket is whole only when every row is bought.
  const headline = rows.length > 0 && bought.length === rows.length ? 'Bought and in your wallet.' : `${bought.length} of ${rows.length} bought`
  const state = unknown.length ? 'We could not confirm every purchase. ' : pending.length ? 'Confirming on Solana. ' : ''

  const legsToRetry = (order: Order) => order.legs.filter((l) => canRetry(l) && !inFlight(l) && !never.includes(l.assetId))

  // Some legs already reached the wallet: a decline then buys nothing more, which is not the same as nothing.
  const someBought = (order: Order) => order.legs.some((l) => l.status === 'confirmed' || isPending(l))

  function fail(e: unknown, order: Order) {
    const pr = buyProblem(e, 'Retry did not start', someBought(order))
    setError({ again: pr.next === 'again' ? order : null, message: pr.text ?? (e instanceof BasketError ? e.message : formatError(e)), title: pr.title })
  }

  // Prices and builds the retry and shows it. The wallet stays closed: approving is a separate tap on exactly this quote.
  async function review(order: Order, note?: string) {
    try {
      setError(null)
      setChecking(null)
      setBusy(order.id)
      if (!wallet.account) await wallet.connect()
      const quote = await quoteRetry(order, legsToRetry(order).map((l) => l.assetId), wallet, setChecking)
      setLook({ note, order, quote })
    } catch (e) {
      setLook(null)
      fail(e, order)
    } finally {
      setBusy(null)
    }
  }

  async function retry(order: Order, reviewed: QuotedRetry) {
    try {
      setError(null)
      setChecking(null)
      setBusy(order.id)
      setSigning(true)
      await retryLegs(order.id, wallet, agreed ? { ...reviewed, unwrapOk: true } : reviewed, { onLeg: setChecking, onWindow: (w) => setUntil(w.expiresAt) })
      setLook(null)
    } catch (e) {
      // An old review, a fee rise or a price refusal shows a new review. It is never approved without another tap.
      if (isFeeRise(e)) return void review(order, 'Fees changed. Check the new numbers, then approve.')
      if (needsNewQuote(e)) return void review(order, 'That review was out of date. This is a new one. Check it, then approve.')
      if (declined(e)) {
        setLook(null)
        // An order where no leg reached the wallet is removed; one with other legs stays.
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
      setSigning(false)
      setUntil(null)
      setBusy(null)
    }
  }

  async function check() {
    setBusy('check')
    await resumePending().catch(() => undefined)
    setBusy(null)
  }

  // A retry is a buy: offered only on a clear yes, and the screen says why when legs wait for it.
  const waiting = orders.filter((o) => legsToRetry(o).length > 0)
  const retryOrders = gate.state === 'allowed' && !update ? waiting : []

  return (
    <View style={{ gap: 14 }}>
      <Receipt>
        <Label>{words.basketLabel}</Label>
        <Serif accessibilityRole="header" style={{ fontSize: 30, fontWeight: '700' }}>{headline}</Serif>
        <Mono style={{ color: p.mute, fontSize: 13 }}>{`${state}${usdc(paid)} of ${usdc(total)} bought`}</Mono>
        <Rule />
        {rows.map(({ l }) => {
          const w = isUnknown(l) ? { text: 'NOT CONFIRMED', tone: 'warn' as const } : LEG_WORD[l.status]
          const shares = sharesText(legShares(l))
          return (
            <View key={l.assetId + l.signature + l.attempt} style={{ gap: 4 }}>
              <Leader label={displayName(l.assetId, l.name)} sub={sentences([shares, l.error ? legWords(l.error) : null])} tone={w.tone} value={usdc(l.micros)} />
              <View style={{ alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                <Stamp text={w.text} tone={w.tone} />
                {solscanUrl(l) ? <TextAction label={'View ' + displayName(l.assetId, l.name) + ' on Solscan'} onPress={() => void Linking.openURL(solscanUrl(l)!)} /> : null}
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
            {legWords(r.l.error as string)}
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
      {signing && (until || !checking) ? <WindowNotice noun="purchase" until={until} /> : null}
      {look ? <RetryReview note={look.note} quote={look.quote} /> : null}
      {look ? <UnwrapConsent agreed={agreed} lamports={look.quote.cost.unwrapsLamports} onChange={setAgreed} /> : null}
      <SellConsent agreed={sellAgreed} mode={look?.quote.mode} onChange={setSellAgreed} />
      {look ? <IssuerDocs issuers={look.quote.legs.map((l) => l.issuer)} /> : null}

      {waiting.length > 0 && gate.state !== 'allowed' ? (
        <Notice title={gate.state === 'refused' ? 'Buying is off' : 'Not checked yet'} tone="warn">{gate.state === 'refused' ? gate.reason : 'A retry is offered once your country has been checked.'}</Notice>
      ) : null}

      {waiting.length > 0 && update && gate.state === 'allowed' ? <UpdateNeeded /> : null}

      {retryOrders.map((o) => {
        const n = legsToRetry(o).length
        if (look?.order.id === o.id) {
          const reviewed = look.quote
          return (
            <View key={o.id} style={{ gap: 10 }}>
              <InkButton
                busy={busy === o.id}
                disabled={busy !== null || shortOf(reviewed) !== null || (reviewed.cost.unwrapsLamports > 0 && !agreed) || sellHeld(reviewed.mode, sellAgreed)}
                hint="Opens your wallet to approve the retry"
                label={reviewed.approvals > 1 ? `Approve in ${reviewed.approvals} steps` : 'Approve and retry'}
                onPress={() => void retry(o, reviewed)}
              />
              <LineButton disabled={busy !== null} label="Back" onPress={() => setLook(null)} />
            </View>
          )
        }
        return <InkButton key={o.id} busy={busy === o.id} disabled={busy !== null} label={busy === o.id ? checkLabel(checking, 'Checking every leg') : `Review retry of ${n} leg${n > 1 ? 's' : ''}`} onPress={() => void review(o)} />
      })}
      {busy !== null && busy !== 'check' && !until ? <CheckProgress at={checking} /> : null}
      {pending.length > unknown.length ? <LineButton disabled={busy !== null} label="Check again" onPress={() => void check()} /> : null}
      {retryable.length === 0 && pending.length === 0 && bought.length > 0 ? <Mono style={{ color: p.mute, fontSize: 12 }}>In your wallet now.</Mono> : null}
    </View>
  )
}
