import { useMobileWallet } from '@wallet-ui/react-native-kit'
import { useEffect, useRef, useState } from 'react'
import { Linking, View } from 'react-native'

import { WindowNotice } from '@/features/basket/ui/approval-window'
import { Chip, InkButton, LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { buyBlock } from '@/features/basket/util/basket'
import { useSpend } from '@/features/basket/data-access/spend-store'
import { DamagedNotice } from '@/features/basket/ui/damaged-notice'
import { FEES_NOTE, solText } from '@/features/basket/ui/fees'
import { sharesText } from '@/features/basket/ui/legs'
import { displayName } from '@/features/basket/ui/names'
import { Label, Leader, Mono, Receipt, Serif, usePaper } from '@/features/basket/ui/paper'
import { buyProblem, needsNewQuote } from '@/features/basket/ui/problems'
import { UnwrapConsent, useUnwrapAgreed } from '@/features/basket/ui/unwrap-consent'
import { useWalletChange } from '@/features/basket/ui/use-wallet-change'
import { isUnknown, UnknownLeg } from '@/features/basket/ui/unknown-leg'
import { isFeeRise } from '@/features/basket/util/buy-basket'
import { isPending } from '@/features/basket/util/order'
import type { Asset, Issuer } from '@/features/shelf/data-access/shelf-api'
import { amountPaid, assertSolPrice, confirmSignature, executeBuy, quoteBuy, resumeShelfBuys, SOL_MINT, shelfStore, type PayWith, type Quote } from '@/features/shelf/util/buy'
import { pinned, type Snap } from '@/features/shelf/util/buy-snap'
import { localMoney } from '@/features/shelf/util/currency'
import { rawUiAmount, sharesFromRaw } from '@/features/shelf/util/shares'
import { formatError } from '@/features/wallet/util/format-error'

// From review until done or cancelled a state carries the snapshot its quote was made for (see pinned).
type BuyState =
  | { s: 'idle' }
  | { s: 'quoting'; snap: Snap }
  | { s: 'quoted'; q: Quote; snap: Snap; note?: string }
  | { s: 'signing'; q: Quote; snap: Snap; until?: number }
  | { s: 'confirming'; snap: Snap }
  | { s: 'done'; sig: string; status: string }
  | { s: 'error'; title: string; message: string; again: boolean }

// The saved single buys have no change feed, so the screen looks again while it is open.
function useShelfBuys() {
  const [orders, setOrders] = useState(() => shelfStore.all())
  useEffect(() => {
    const t = setInterval(() => setOrders(shelfStore.all()), 2000)
    return () => clearInterval(t)
  }, [])
  return orders
}

export function BuyPanel({ asset: liveAsset, issuer: liveIssuer, fx }: { asset: Asset; issuer: Issuer; fx: { cur: string; rate: number } | null }) {
  const p = usePaper()
  const wallet = useMobileWallet()
  const [amount, setAmount] = useState(1)
  const [payWith, setPayWith] = useState<PayWith>('USDC')
  const [st, setSt] = useState<BuyState>({ s: 'idle' })
  const quote = st.s === 'quoted' || st.s === 'signing' ? st.q : null
  const [agreed, setAgreed] = useUnwrapAgreed(quote)
  const liveSnap: Snap = { asset: liveAsset, issuer: liveIssuer }
  // Read at the moment a review starts, so a new quote after an out of date one is for the issuer that is best now.
  const liveRef = useRef(liveSnap)
  useEffect(() => {
    liveRef.current = liveSnap
  })
  const { asset, issuer } = pinned(st, liveSnap)
  useWalletChange(wallet.account?.address, () => setSt((s) => (s.s === 'error' || s.s === 'quoted' ? { s: 'idle' } : s)))
  // undefined while the SOL price is being checked, a reason when SOL is off, null when SOL can be offered.
  const [solOff, setSolOff] = useState<string | null | undefined>(undefined)
  const blocked = buyBlock(useSpend().country)
  useEffect(() => void resumeShelfBuys().catch(() => undefined), [])
  const { solReference, servedAt, heardAt } = asset
  useEffect(() => {
    let live = true
    const price = solReference?.price
    const inAmount = typeof price === 'number' && price > 0 ? String(Math.round((amount / price) * 1e9)) : '0'
    assertSolPrice({ inAmount, inputMint: SOL_MINT, usdMicros: Math.round(amount * 1e6) }, { servedAt, heardAt, solReference }).then(
      () => live && setSolOff(null),
      (e) => live && setSolOff(e instanceof Error ? e.message : formatError(e)),
    )
    return () => void (live = false)
  }, [amount, solReference, servedAt, heardAt])
  const pay: PayWith = solOff === null ? payWith : 'USDC'
  const fail = (e: unknown) => {
    const pr = buyProblem(e, 'Not bought')
    setSt({ again: pr.next === 'again', message: pr.text ?? formatError(e), s: 'error', title: pr.title })
  }
  const decimals = issuer.decimals ?? 0
  const shares = (outAmount: string) => sharesFromRaw(rawUiAmount(outAmount, decimals), issuer.multiplier)
  const name = displayName(asset.id, asset.name)

  const mine = useShelfBuys().flatMap((o) => o.legs.filter((l) => l.mint === issuer.mint).map((l) => ({ l, o })))
  const live = st.s === 'signing' || st.s === 'confirming'
  // A new amount or currency now would sit next to a quote or a purchase made for the old one.
  const working = live || st.s === 'quoting'
  const unknown = live ? [] : mine.filter((x) => isUnknown(x.l))
  const inFlight = mine.some((x) => isPending(x.l))
  const damaged = shelfStore.damaged?.() ?? false
  const off = damaged || inFlight || blocked !== null

  async function review(note?: string) {
    const snap = liveRef.current
    const { asset: a, issuer: i } = snap
    try {
      setSt({ s: 'quoting', snap })
      const account = wallet.account ?? (await wallet.connect())
      const q = await quoteBuy(amount, pay, i.mint, account.address, { decimals: i.decimals ?? 0, heardAt: a.heardAt, mint: i.mint, multiplier: i.multiplier, reference: a.reference.price, servedAt: a.servedAt, solReference: a.solReference })
      if (!q.cost) throw new Error('The network fee and account rent could not be read, so this purchase is not offered.')
      setSt({ note, q, s: 'quoted', snap })
    } catch (e) {
      fail(e)
    }
  }

  async function buy(q: Quote, snap: Snap) {
    const { asset: a, issuer: i } = snap
    try {
      const account = wallet.account ?? (await wallet.connect())
      setSt({ q, s: 'signing', snap })
      const sig = await executeBuy(
        wallet,
        account.address,
        agreed ? { ...q, unwrapOk: true } : q,
        { decimals: i.decimals ?? 0, heardAt: a.heardAt, mint: i.mint, multiplier: i.multiplier, name: a.name, reference: a.reference.price, servedAt: a.servedAt, solReference: a.solReference, symbol: i.symbol },
        (until) => setSt((s) => (s.s === 'signing' ? { ...s, until } : s)),
      )
      setSt({ s: 'confirming', snap })
      setSt({ s: 'done', sig, status: await confirmSignature(sig) })
    } catch (e) {
      if (isFeeRise(e)) return void review(FEES_NOTE)
      if (needsNewQuote(e)) return void review('That quote was out of date. This is a new one. Check it, then approve.')
      fail(e)
    }
  }

  const q = quote
  const cost = q?.cost ?? null
  const got = q ? shares(q.outAmount) : null
  const unwraps = cost?.unwrapsLamports ?? 0
  const paidSub = q && solReference && q.inputMint === SOL_MINT ? `about $${((Number(q.inAmount) / 1e9) * solReference.price).toFixed(2)}, never more than this` : 'never more than this'

  return (
    <View style={{ gap: 12 }}>
      <Serif accessibilityRole="header" style={{ fontSize: 22, fontWeight: '700' }}>{`Buy a little of ${name}`}</Serif>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {[0.1, 1, 5, 25].map((n) => (
          <Chip key={n} disabled={working} label={n < 1 ? `$${n.toFixed(2)}` : `$${n}`} on={amount === n} onPress={() => { setAmount(n); setSt({ s: 'idle' }) }} />
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {(['USDC', 'SOL'] as const).map((c) => (
          <Chip key={c} disabled={working || (c === 'SOL' && solOff !== null)} label={`Pay with ${c}`} on={pay === c} onPress={() => { setPayWith(c); setSt({ s: 'idle' }) }} />
        ))}
      </View>
      {typeof solOff === 'string' ? <Mono style={{ color: p.mute, fontSize: 13 }}>{solOff}</Mono> : null}
      {fx ? <Mono style={{ color: p.mute, fontSize: 13 }}>{`$${amount} is about ${localMoney(amount, fx)} at the USDC rate today.`}</Mono> : null}

      {blocked ? <Notice title="Buying is off" tone="warn">{blocked}</Notice> : null}
      {damaged ? <DamagedNotice /> : null}
      {unknown.map(({ l, o }) => (
        <UnknownLeg key={o.id} leg={l} noun="purchase" orderId={o.id} store={shelfStore} />
      ))}
      {inFlight && !damaged && !live && unknown.length === 0 ? <Notice title="A purchase of this stock is being confirmed" tone="ink">It finishes on its own. You can buy again when it is done.</Notice> : null}

      {q && cost ? (
        <Receipt torn={false}>
          <Label>Your purchase</Label>
          <Leader label="Token" sub={`issued by ${issuer.issuer}`} value={issuer.symbol} />
          <Leader strong label="You pay" sub={paidSub} value={amountPaid(q)} />
          <Leader label="You get about" sub={q.routePlan.map((r) => r.swapInfo.label).join(', ')} value={got === null ? 'unknown' : (sharesText(got) as string)} />
          <Leader label="Network fee" value={solText(cost.feeLamports)} />
          <Leader
            label="Account rent"
            sub={cost.newAccounts ? `held by the network for ${cost.newAccounts} new account${cost.newAccounts > 1 ? 's' : ''} in your wallet` : 'no new accounts needed'}
            value={solText(cost.rentLamports)}
          />
          <Leader label="Price impact" value={(Number(q.priceImpactPct) * 100).toFixed(2) + '%'} />
        </Receipt>
      ) : null}

      <UnwrapConsent agreed={agreed} lamports={unwraps} onChange={setAgreed} />
      {st.s === 'quoted' && st.note ? <Notice title={st.note} tone="ink" /> : null}
      {st.s === 'signing' && st.until ? <WindowNotice noun="purchase" onAgain={() => void review('Check the numbers again, then approve.')} until={st.until} /> : null}
      {st.s === 'confirming' ? <Notice title="Sent" tone="ink">Waiting for Solana to confirm it. It is not bought until then.</Notice> : null}
      {st.s === 'done' ? (
        <View style={{ gap: 4 }}>
          <Notice title="Bought and in your wallet" tone="good">{`The swap ${st.status} on Solana.`}</Notice>
          <TextAction label="View on Solscan" onPress={() => void Linking.openURL(`https://solscan.io/tx/${st.sig}`)} />
        </View>
      ) : null}
      {st.s === 'error' ? (
        <View style={{ gap: 8 }}>
          <Notice title={st.title} tone="bad">{st.message}</Notice>
          {st.again ? <LineButton label="Try again" onPress={() => void review()} /> : null}
        </View>
      ) : null}
      {wallet.account ? <Mono selectable style={{ color: p.mute, fontSize: 12 }}>{`Paying from ${wallet.account.address}`}</Mono> : null}

      {st.s === 'quoted' ? (
        <InkButton disabled={off || !st.q.cost || (unwraps > 0 && !agreed)} hint="Opens your wallet to approve the purchase" label="Approve and buy" onPress={() => void buy(st.q, st.snap)} />
      ) : (
        <InkButton
          busy={st.s === 'quoting' || st.s === 'signing' || st.s === 'confirming'}
          disabled={off}
          label={st.s === 'quoting' ? 'Checking the route and fees' : st.s === 'signing' ? 'Opening your wallet' : st.s === 'confirming' ? 'Confirming on Solana' : wallet.account ? `Review $${amount < 1 ? amount.toFixed(2) : amount} of ${issuer.symbol}` : 'Connect wallet to review'}
          onPress={() => void review()}
        />
      )}
      {st.s === 'quoted' ? <LineButton label="Back" onPress={() => setSt({ s: 'idle' })} /> : null}
      <Mono style={{ color: p.mute, fontSize: 12, lineHeight: 17 }}>
        Routed by Jupiter and approved in your wallet. A tokenized stock follows the company&apos;s share price, can lose value and may not carry voting rights. Not available to US persons.
      </Mono>
    </View>
  )
}
