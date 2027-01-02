import { IssuerDocs } from '@/features/basket/ui/issuer-docs'
import { buyWords, sellHeld } from '@/features/basket/util/buy-gate'
import { useBuyGate } from '@/features/basket/ui/use-buy-gate'
import { useQuery } from '@tanstack/react-query'
import { router } from 'expo-router'
import { useMemo, useRef, useState } from 'react'
import { Alert, View } from 'react-native'
import { useMobileWallet } from '@wallet-ui/react-native-kit'

import { lastBasket, orderStore, useOrders } from '@/features/basket/data-access/basket-orders'
import { neverBuy, setCountry, skipWeek, unskipWeek, useSpend } from '@/features/basket/data-access/spend-store'
import { WindowNotice } from '@/features/basket/ui/approval-window'
import { InkButton, LineButton, Notice, TextAction, Chip } from '@/features/basket/ui/buttons'
import { CheckProgress } from '@/features/basket/ui/check-progress'
import { checkLabel } from '@/features/basket/ui/check-words'
import { useCatalog } from '@/features/basket/ui/company-picker'
import { CountryPicker } from '@/features/basket/ui/country-picker'
import { DamagedNotice } from '@/features/basket/ui/damaged-notice'
import { FEES_NOTE, inDollars, solText } from '@/features/basket/ui/fees'
import { leastText, sharesText } from '@/features/basket/ui/legs'
import { leftOutView, planToQuote } from '@/features/basket/ui/left-out'
import { dayLabel, reasonFor, spendMoney, usdc } from '@/features/basket/ui/money'
import { displayName } from '@/features/basket/ui/names'
import { Label, Leader, Mono, Receipt, Rule, Serif, usePaper } from '@/features/basket/ui/paper'
import { buyProblem, needsNewQuote } from '@/features/basket/ui/problems'
import { SellConsent } from '@/features/basket/ui/sell-consent'
import { UnwrapConsent, useUnwrapAgreed } from '@/features/basket/ui/unwrap-consent'
import { useWalletChange } from '@/features/basket/ui/use-wallet-change'
import { BasketError, buyBasket, isFeeRise, quoteBasket, type LegProgress, type QuotedBasket } from '@/features/basket/util/buy-basket'
import {
  basketOpensAt,
  INDEX_LEG,
  INDEX_NAME,
  planAgain,
  planBasket,
  resolvePlan,
  weekKey,
  whereItWent,
  type BasketPlan,
} from '@/features/basket/util/basket'
import { shelfApi, type BasketLeg } from '@/features/shelf/data-access/shelf-api'
import { formatError } from '@/features/wallet/util/format-error'

type Review =
  | { s: 'idle' }
  | { s: 'quoting' }
  | { s: 'quoted'; q: QuotedBasket; note?: string }
  | { s: 'signing'; q: QuotedBasket; until?: number }
  | { s: 'error'; title: string; message: string; again: boolean }

// An approved quote older than this is rebuilt before the wallet is asked: the buy step refuses anything older than two minutes, and proving five swaps again takes about fifteen seconds on the public node.
const FRESH_MS = 85_000

// Pre-wallet look at the basket: the server prices each leg and says why a leg cannot be bought. A leg that cannot is dropped and the budget re-split.
async function previewPlan(plan: BasketPlan, country: string | null) {
  const quotes = new Map<string, BasketLeg>()
  const resolved = await resolvePlan(plan, async (p) => {
    const res = await shelfApi.basket(
      p.legs.map((l) => l.assetId),
      p.legs.map((l) => l.micros),
      p.indexMicros || undefined,
      country,
    )
    const byId = new Map(res.legs.map((l) => [l.id, l]))
    const asked = [...p.legs.map((l) => ({ id: l.assetId, micros: l.micros })), ...(p.indexMicros ? [{ id: INDEX_LEG, micros: p.indexMicros }] : [])]
    const out: Record<string, string | null> = {}
    for (const { id, micros } of asked) {
      const s = id === INDEX_LEG ? res.index : byId.get(id)
      if (s) quotes.set(id, s)
      out[id] = !s ? 'No live quote for this company right now' : !s.buyable ? (s.reason ?? 'Not buyable right now') : s.micros !== micros ? 'The quote was for a different amount' : null
    }
    return out
  })
  return { ...resolved, quotes }
}

export function OpenBasket({ week, now, currency, onSigning }: { week: string; now: number; currency: string; onSigning: (on: boolean) => void }) {
  const p = usePaper()
  const spend = useSpend()
  const orders = useOrders()
  const wallet = useMobileWallet()
  const catalog = useCatalog()
  const [again, setAgain] = useState(false)
  const [review, setReview] = useState<Review>({ s: 'idle' })
  const [checking, setChecking] = useState<LegProgress | null>(null)
  const attempt = useRef(0)
  const flying = useRef(0)
  const last = useMemo(() => lastBasket(orders, wallet.account?.address), [orders, wallet.account?.address])
  const quoted = review.s === 'quoted' || review.s === 'signing' ? review.q : null
  const [agreed, setAgreed] = useUnwrapAgreed(quoted)
  const [sellAgreed, setSellAgreed] = useUnwrapAgreed(review.s === 'quoted' || review.s === 'signing' ? review.q : null)
  const gate = useBuyGate()
  const words = buyWords(gate)
  // Only a clear yes shows prices, buttons and purchases to come.
  const closed = gate.state !== 'allowed'
  const damaged = orderStore.damaged?.() ?? false
  const skipped = spend.skippedWeeks.includes(week)
  // A refusal or a review was about the old wallet. A sale already with the wallet is left alone.
  useWalletChange(wallet.account?.address, () => setReview((r) => (r.s === 'error' || r.s === 'quoted' ? { s: 'idle' } : r)))

  const names = useMemo(() => {
    const m = new Map<string, string>()
    for (const c of catalog.data?.companies ?? []) m.set(c.id, displayName(c.id, c.name))
    for (const x of [...spend.habits, ...spend.entries]) if (x.assetId && !m.has(x.assetId)) m.set(x.assetId, displayName(x.assetId, x.name))
    return m
  }, [catalog.data, spend.habits, spend.entries])
  const nameOf = (id: string) => (id === INDEX_LEG ? INDEX_NAME : (names.get(id) ?? id))

  const plan = useMemo(
    () =>
      again && last.length
        ? planAgain(last, { budgetMicros: spend.budgetMicros, never: spend.never, week })
        : planBasket({ budgetMicros: spend.budgetMicros, currency, entries: spend.entries, excluded: spend.never, habits: spend.habits, week }),
    [again, last, spend.budgetMicros, spend.never, spend.entries, spend.habits, currency, week],
  )
  const empty = plan.legs.length === 0 && plan.indexMicros === 0
  const localLegs = [...plan.legs.map((l) => ({ assetId: l.assetId, micros: l.micros })), ...(plan.indexMicros ? [{ assetId: INDEX_LEG, micros: plan.indexMicros }] : [])]

  const preview = useQuery({
    enabled: !closed && !skipped && !empty,
    queryFn: () => previewPlan(plan, spend.country),
    queryKey: ['basket-preview', week, plan, spend.country],
    retry: 1,
    staleTime: 60_000,
  })

  // Said before anything else, on every branch below.
  const notice =
    gate.state === 'allowed' ? null : !spend.country ? (
      <Receipt>
        <Label>Where you live</Label>
        <Mono style={{ fontSize: 14, lineHeight: 20 }}>Where do you live? Baskets are not offered in every country.</Mono>
        <CountryPicker onPick={setCountry} value={spend.country} />
      </Receipt>
    ) : gate.state === 'refused' ? (
      <Notice title="Buying is off" tone="warn">{gate.reason}</Notice>
    ) : (
      <Notice title="Not checked yet" tone="ink">Your country could not be checked yet. It is checked again, and your spending is still recorded.</Notice>
    )

  if (skipped) {
    return (
      <View style={{ gap: 12 }}>
        {notice}
        <Notice title="You skipped this basket" tone="ink">{words.skipped(dayLabel(basketOpensAt(now)))}</Notice>
        <LineButton label="Undo skip" onPress={() => unskipWeek(week)} />
      </View>
    )
  }

  if (empty) {
    return (
      <View style={{ gap: 12 }}>
        {notice}
        <Notice title={words.emptyTitle} tone="ink">{words.emptyBody(dayLabel(basketOpensAt(now)))}</Notice>
        <InkButton label="Add what you spend on" onPress={() => router.push('/basket/spend')} />
      </View>
    )
  }

  async function connect() {
    return wallet.account ?? (await wallet.connect())
  }

  const fail = (e: unknown) => {
    const pr = buyProblem(e, 'Not started')
    setReview({ again: pr.next === 'again', message: pr.text ?? (e instanceof BasketError ? e.message : formatError(e)), s: 'error', title: pr.title })
  }

  async function quote(note?: string) {
    attempt.current++
    try {
      setChecking(null)
      setReview({ s: 'quoting' })
      const account = await connect()
      // The preview plan carries what it already left out, so the review lists it.
      const q = await quoteBasket(planToQuote(preview.data, plan), account.address, wallet, setChecking)
      setReview({ note, q, s: 'quoted' })
    } catch (e) {
      fail(e)
    }
  }

  async function approve(q: QuotedBasket) {
    if (Date.now() - q.at > FRESH_MS) return quote('Prices were refreshed. Check the new numbers, then approve.')
    const mine = ++attempt.current
    try {
      setChecking(null)
      setReview({ q, s: 'signing' })
      flying.current++
      onSigning(true)
      await buyBasket(agreed ? { ...q, unwrapOk: true } : q, wallet, { onLeg: setChecking, onWindow: (w) => setReview((r) => (r.s === 'signing' ? { ...r, until: w.expiresAt } : r)) })
      if (mine === attempt.current) setReview({ s: 'idle' })
    } catch (e) {
      if (mine !== attempt.current) return
      if (isFeeRise(e)) return void quote(FEES_NOTE)
      if (needsNewQuote(e)) return void quote('That quote was out of date. This is a new one. Check it, then approve.')
      fail(e)
    } finally {
      flying.current = Math.max(0, flying.current - 1)
      onSigning(flying.current > 0)
    }
  }

  function never(id: string) {
    Alert.alert('Never buy ' + nameOf(id) + '?', 'It stays out of every basket until you allow it again in What you spend on.', [
      { text: 'Keep it' },
      { onPress: () => neverBuy(id), style: 'destructive', text: 'Never buy' },
    ])
  }

  const reviewing = review.s === 'quoted' || review.s === 'signing'
  const offline = preview.isError && !preview.data
  const recorded = spendMoney(spend.entries.filter((e) => weekKey(e.at) === weekKey(now)).reduce((sum, e) => sum + e.amountCents, 0), currency)
  const leftOut = leftOutView({
    dropped: quoted ? quoted.dropped : (preview.data?.dropped ?? []),
    finalPlan: quoted ? quoted.plan : preview.data?.plan,
    input: { budgetMicros: spend.budgetMicros, currency, entries: spend.entries, excluded: spend.never, habits: spend.habits, week },
    nameOf,
    again,
    last,
    plan,
  })
  const toIndex = preview.data ? whereItWent(quoted ? quoted.plan : preview.data.plan).toIndex : 0

  return (
    <View style={{ gap: 14 }}>
      {damaged ? <DamagedNotice /> : null}

      {notice}

      {!closed && last.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Chip label="From my spending" on={!again} onPress={() => { setAgain(false); setReview({ s: 'idle' }) }} />
          <Chip label="Same as last time" on={again} onPress={() => { setAgain(true); setReview({ s: 'idle' }) }} />
        </View>
      ) : null}

      {closed ? null : (
        <Receipt>
          <Label>{words.basketLabel}</Label>
          {preview.isPending && !offline ? <Mono style={{ color: p.mute, fontSize: 14 }}>Pricing every company...</Mono> : null}
          {offline ? (
            <View style={{ gap: 8 }}>
              <Notice title="Prices are not live right now" tone="warn">{formatError(preview.error)}</Notice>
              <Mono style={{ color: p.mute, fontSize: 13, lineHeight: 19 }}>Here is how your spending splits, before prices:</Mono>
              {localLegs.map((l) => (
                <Leader key={l.assetId} label={nameOf(l.assetId)} sub={l.assetId === INDEX_LEG ? 'spending with no company on Solana' : (reasonFor(l.assetId, spend.entries, spend.habits, week, currency) ?? undefined)} value={usdc(l.micros)} />
              ))}
            </View>
          ) : null}
          {(quoted ? quoted.legs : (preview.data?.plan.legs ?? []).map((l) => ({ assetId: l.assetId, micros: l.micros }))).map((l) => {
            const s = preview.data?.quotes.get(l.assetId)
            const q = quoted?.legs.find((x) => x.assetId === l.assetId)
            const shares = q ? q.shares : s?.price ? l.micros / 1e6 / s.price : null
            const impact = q ? q.priceImpactPct : s?.priceImpactPct
            const trip = q ? q.roundTripPct : s?.roundTripPct
            const why =
              l.assetId === INDEX_LEG
                ? toIndex
                  ? `includes ${usdc(toIndex)} from what was left out`
                  : 'spending with no company on Solana'
                : reasonFor(l.assetId, spend.entries, spend.habits, week, currency)
            const bits = [
              why,
              q ? `about ${sharesText(q.shares)}, at least ${leastText(q.minShares)}` : typeof shares === 'number' ? '~' + shares.toLocaleString(undefined, { maximumFractionDigits: shares < 1 ? 4 : 2 }) + ' × share price' : null,
              typeof impact === 'number' ? 'price impact ' + impact.toFixed(2) + '%' : null,
              typeof trip === 'number' ? 'round trip ' + (Math.abs(trip) < 0.05 ? 0 : trip).toFixed(1) + '%' : null,
            ].filter(Boolean)
            return (
              <View key={l.assetId} style={{ gap: 2 }}>
                <Leader label={s?.name ? displayName(l.assetId, s.name) : nameOf(l.assetId)} sub={bits.join('. ')} value={usdc(l.micros)} />
                {reviewing || l.assetId === INDEX_LEG ? null : <TextAction label={'Never buy ' + nameOf(l.assetId)} onPress={() => never(l.assetId)} />}
              </View>
            )
          })}
          {preview.data && preview.data.plan.indexMicros > 0 && !quoted ? (
            <View style={{ gap: 2 }}>
              <Leader
                label={INDEX_NAME}
                sub={[toIndex ? `includes ${usdc(toIndex)} from what was left out` : 'spending with no company on Solana', preview.data.quotes.get(INDEX_LEG)?.priceImpactPct != null ? 'price impact ' + preview.data.quotes.get(INDEX_LEG)!.priceImpactPct!.toFixed(2) + '%' : null].filter(Boolean).join('. ')}
                value={usdc(preview.data.plan.indexMicros)}
              />
            </View>
          ) : null}
          {leftOut.rows.length > 0 || leftOut.lines.length > 0 ? (
            <View style={{ gap: 6 }}>
              <Rule />
              <Label>Left out</Label>
              {leftOut.rows.map((d) => (
                <Leader key={d.assetId} label={d.name} sub={[d.micros ? `${usdc(d.micros)} planned` : null, d.reason].filter(Boolean).join('. ')} tone="warn" value="not bought" />
              ))}
              {leftOut.lines.map((line) => (
                <Mono key={line} style={{ fontSize: 13, lineHeight: 19 }}>{line}</Mono>
              ))}
            </View>
          ) : null}
          <Rule dashed={false} />
          <Leader
            strong
            label="Basket"
            value={usdc(quoted ? quoted.budgetMicros : preview.data ? preview.data.plan.legs.reduce((s, l) => s + l.micros, 0) + preview.data.plan.indexMicros : offline ? localLegs.reduce((s, l) => s + l.micros, 0) : 0)}
          />
          {quoted ? (
            <>
              <Leader label="Network fees" sub={inDollars(quoted.cost.feeLamports, quoted.cost.solUsdMicros).sub ?? undefined} value={inDollars(quoted.cost.feeLamports, quoted.cost.solUsdMicros).value} />
              <Leader
                label="Account rent"
                sub={`${quoted.cost.solUsdMicros === null ? '' : solText(quoted.cost.rentLamports) + ', '}${quoted.cost.newAccounts ? `a one-time network cost to open ${quoted.cost.newAccounts} new stock account${quoted.cost.newAccounts > 1 ? 's' : ''} in your wallet. Stockpile does not return it` : 'no new accounts needed'}`}
                value={inDollars(quoted.cost.rentLamports, quoted.cost.solUsdMicros).value}
              />
              <Leader strong label="Cost to buy" sub={quoted.cost.pctOfBasket === null ? 'paid in SOL' : quoted.cost.pctOfBasket.toFixed(1) + '% of the basket, paid in SOL'} value={inDollars(quoted.cost.totalLamports, quoted.cost.solUsdMicros).value} />
            </>
          ) : null}
        </Receipt>
      )}

      {review.s === 'quoted' && review.note ? <Notice title={review.note} tone="ink" /> : null}
      {review.s === 'signing' && (review.until || !checking) ? <WindowNotice noun="purchase" until={review.until} /> : null}
      {review.s === 'error' ? (
        <View style={{ gap: 8 }}>
          <Notice title={review.title} tone="bad">{review.message}</Notice>
          {review.again ? <LineButton label="Try again" onPress={() => void quote()} /> : null}
        </View>
      ) : null}
      {quoted && quoted.balances.usdcMicros < quoted.budgetMicros ? (
        <Notice title="Not enough USDC" tone="bad">{`You have ${usdc(quoted.balances.usdcMicros)} USDC and this basket needs ${usdc(quoted.budgetMicros)}. Add USDC to your wallet and check again.`}</Notice>
      ) : null}
      {quoted && quoted.balances.lamports < quoted.cost.totalLamports ? (
        <Notice title="Not enough SOL for fees" tone="bad">{`You have ${(quoted.balances.lamports / 1e9).toFixed(5)} SOL and the fees and rent need ${(quoted.cost.totalLamports / 1e9).toFixed(5)}.`}</Notice>
      ) : null}
      {quoted && quoted.approvals > 1 ? (
        <Notice title={`Your wallet will ask ${quoted.approvals} times`} tone="ink">{`It takes ${quoted.maxPerRequest} transaction${quoted.maxPerRequest > 1 ? 's' : ''} per approval. Approve each one.`}</Notice>
      ) : null}
      <SellConsent agreed={sellAgreed} mode={quoted?.mode} onChange={setSellAgreed} />

      {quoted ? <UnwrapConsent agreed={agreed} lamports={quoted.cost.unwrapsLamports} onChange={setAgreed} /> : null}

      {reviewing ? <Notice title="A tokenized stock follows a company's share price. Its value can fall, and it may not carry voting rights." tone="ink" /> : null}

      {!closed && reviewing && quoted ? <IssuerDocs issuers={quoted.legs.map((l) => l.issuer)} /> : null}

      {closed ? null : reviewing && quoted ? (
        <InkButton
          busy={review.s === 'signing'}
          disabled={damaged || quoted.balances.usdcMicros < quoted.budgetMicros || quoted.balances.lamports < quoted.cost.totalLamports || (quoted.cost.unwrapsLamports > 0 && !agreed) || sellHeld(quoted.mode, sellAgreed)}
          hint="Opens your wallet to approve the purchase"
          label={review.s === 'signing' ? (review.until ? 'Waiting for your wallet' : checkLabel(checking, 'Waiting for your wallet')) : quoted.approvals > 1 ? `Approve in ${quoted.approvals} steps` : 'Approve and buy'}
          onPress={() => void approve(quoted)}
        />
      ) : (
        <InkButton
          busy={review.s === 'quoting' || (offline && preview.isFetching)}
          disabled={damaged || (!offline && (!preview.data || preview.data.plan.legs.length + (preview.data.plan.indexMicros ? 1 : 0) === 0))}
          label={review.s === 'quoting' ? checkLabel(checking, 'Checking every leg') : offline ? 'Try pricing again' : !preview.data ? 'Pricing every company' : wallet.account ? 'Review and approve' : 'Connect wallet to review'}
          onPress={() => (offline ? void preview.refetch() : void quote())}
        />
      )}
      {review.s === 'quoting' || (review.s === 'signing' && !review.until) ? <CheckProgress at={checking} /> : null}
      {reviewing ? <LineButton disabled={review.s === 'signing'} label="Back to the basket" onPress={() => setReview({ s: 'idle' })} /> : null}
      {!closed && !reviewing ? <LineButton label="Skip this week" onPress={() => skipWeek(week)} /> : null}
      {words.footer(recorded, dayLabel(basketOpensAt(now))) ? <Mono style={{ color: p.mute, fontSize: 12, lineHeight: 17 }}>{words.footer(recorded, dayLabel(basketOpensAt(now)))}</Mono> : null}
      {words.holdings ? <Serif style={{ color: p.mute, fontSize: 12 }}>{words.holdings}</Serif> : null}
    </View>
  )
}
