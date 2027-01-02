import { IssuerDocs } from '@/features/basket/ui/issuer-docs'
import { sellHeld, type WalletMode } from '@/features/basket/util/buy-gate'
import { useBuyGate } from '@/features/basket/ui/use-buy-gate'
import { useMobileWallet } from '@wallet-ui/react-native-kit'
import { useEffect, useRef, useState } from 'react'
import { Linking, View } from 'react-native'

import { WindowNotice } from '@/features/basket/ui/approval-window'
import { Chip, InkButton, LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { DamagedNotice } from '@/features/basket/ui/damaged-notice'
import { FEES_NOTE, solText } from '@/features/basket/ui/fees'
import { leastText, legShares, sharesText } from '@/features/basket/ui/legs'
import { shortDate } from '@/features/basket/ui/money'
import { displayName } from '@/features/basket/ui/names'
import { Label, Leader, Mono, Receipt, Serif, usePaper } from '@/features/basket/ui/paper'
import { buyProblem, needsNewQuote } from '@/features/basket/ui/problems'
import { SellConsent } from '@/features/basket/ui/sell-consent'
import { UnwrapConsent, useUnwrapAgreed } from '@/features/basket/ui/unwrap-consent'
import { UpdateNeeded, useUpdateNeeded } from '@/features/basket/ui/update-needed'
import { CheckProgress } from '@/features/basket/ui/check-progress'
import { useWalletChange } from '@/features/basket/ui/use-wallet-change'
import { isUnknown, UnknownLeg } from '@/features/basket/ui/unknown-leg'
import { isFeeRise } from '@/features/basket/util/buy-basket'
import { isPending } from '@/features/basket/util/order'
import type { Asset, Issuer } from '@/features/shelf/data-access/shelf-api'
import { amountPaid, assertSolPrice, confirmSignature, executeBuy, quoteBuy, resumeShelfBuys, singleBuyWallet, SOL_MINT, shelfStore, type PayWith, type Quote } from '@/features/shelf/util/buy'
import { afterFail, afterWalletChange, boughtOf, landed, lastConfirmed, pinned, type BuyState, type Snap } from '@/features/shelf/util/buy-snap'
import { localMoney } from '@/features/shelf/util/currency'
import { rawUiAmount, sharesFromRaw } from '@/features/shelf/util/shares'
import { formatError } from '@/features/wallet/util/format-error'

const failed = (e: unknown): BuyState => {
  const pr = buyProblem(e, 'Not bought')
  return { again: pr.next === 'again', message: pr.text ?? formatError(e), s: 'error', title: pr.title }
}

// The saved single buys have no change feed, so the screen looks again while it is open.
function useShelfBuys() {
  const [orders, setOrders] = useState(() => shelfStore.all())
  useEffect(() => {
    const t = setInterval(() => setOrders(shelfStore.all()), 2000)
    return () => clearInterval(t)
  }, [])
  return orders
}

// issuer is null while the shelf names no best issuer. A purchase in progress keeps the one it started with, and a result stays until it is dismissed.
export function BuyPanel({ asset: liveAsset, issuer: liveIssuer, fx }: { asset: Asset; issuer: Issuer | null; fx: { cur: string; rate: number } | null }) {
  const p = usePaper()
  const wallet = useMobileWallet()
  const [amount, setAmount] = useState(1)
  const [payWith, setPayWith] = useState<PayWith>('USDC')
  const [st, setSt] = useState<BuyState>({ s: 'idle' })
  const quote = st.s === 'quoted' || st.s === 'signing' ? st.q : null
  const [agreed, setAgreed] = useUnwrapAgreed(quote)
  const [sellAgreed, setSellAgreed] = useUnwrapAgreed(quote)
  const [mode, setMode] = useState<WalletMode | null>(null)
  const liveSnap: Snap | null = liveIssuer ? { asset: liveAsset, issuer: liveIssuer } : null
  // The last best issuer the shelf named: what a result or a purchase keeps when a refresh names none.
  const [last, setLast] = useState(liveSnap)
  if (liveSnap && (liveSnap.issuer !== last?.issuer || liveSnap.asset !== last.asset)) setLast(liveSnap)
  // Read at the moment a review starts, so a new quote after an out of date one is for the issuer that is best now. addrRef is the wallet connected now, for answers that arrive late.
  const liveRef = useRef(last)
  const addrRef = useRef<string | undefined>(wallet.account?.address)
  // The number of the latest review asked for: an older answer that arrives after a newer request is dropped.
  const askedRef = useRef(0)
  useEffect(() => {
    liveRef.current = last
    addrRef.current = wallet.account?.address
  })
  const view = pinned(st, liveSnap, last)
  const asset = view?.asset ?? liveAsset
  const issuer = view?.issuer ?? null
  useWalletChange(wallet.account?.address, (from) => setSt((s) => afterWalletChange(s, from)))
  // undefined while the SOL price is being checked, a reason when SOL is off, null when SOL can be offered.
  const [solOff, setSolOff] = useState<string | null | undefined>(undefined)
  const gate = useBuyGate()
  const update = useUpdateNeeded()
  // Only a clear yes shows amounts and a review, and the answer that came with these prices counts too.
  const blocked = gate.state !== 'allowed' || !!liveAsset.buyRefusal
  useEffect(() => void resumeShelfBuys().catch(() => undefined), [])
  const { solReference, servedAt, heardAt, heardWall } = asset
  useEffect(() => {
    let live = true
    const price = solReference?.price
    const inAmount = typeof price === 'number' && price > 0 ? String(Math.round((amount / price) * 1e9)) : '0'
    assertSolPrice({ inAmount, inputMint: SOL_MINT, usdMicros: Math.round(amount * 1e6) }, { servedAt, heardAt, heardWall, solReference }).then(
      () => live && setSolOff(null),
      (e) => live && setSolOff(e instanceof Error ? e.message : formatError(e)),
    )
    return () => void (live = false)
  }, [amount, solReference, servedAt, heardAt, heardWall])
  const pay: PayWith = solOff === null ? payWith : 'USDC'
  const name = displayName(asset.id, asset.name)

  const mine = boughtOf(useShelfBuys(), asset.issuers, wallet.account?.address)
  const past = lastConfirmed(mine)
  const live = st.s === 'signing' || st.s === 'confirming'
  // A new amount or currency now would sit next to a quote or a purchase made for the old one.
  const working = live || st.s === 'quoting'
  const unknown = live ? [] : mine.filter((x) => isUnknown(x.l))
  const inFlight = mine.some((x) => isPending(x.l))
  const damaged = shelfStore.damaged?.() ?? false
  const off = damaged || inFlight

  async function review(note?: string) {
    const snap = liveRef.current
    if (!snap) return
    const { asset: a, issuer: i } = snap
    let owner: string | undefined
    const asked = ++askedRef.current
    try {
      setSt({ s: 'quoting', snap })
      const account = wallet.account ?? (await wallet.connect())
      owner = account.address
      if (!wallet.account) addrRef.current = owner
      const q = await quoteBuy(amount, pay, i.mint, account.address, { decimals: i.decimals ?? 0, heardAt: a.heardAt, heardWall: a.heardWall, company: a.id, issuer: i.issuer, mint: i.mint, multiplier: i.multiplier, reference: a.reference.price, servedAt: a.servedAt, solReference: a.solReference })
      if (!q.cost) throw new Error('The network fee and account rent could not be read, so this purchase is not offered.')
      // Asked the same way executeBuy asks, so the warning is on screen before the wallet that needs it opens.
      setMode(await singleBuyWallet(wallet, account.address))
      setSt((s) => landed(s, owner, addrRef.current, { note, q, s: 'quoted', snap }, asked, askedRef.current))
    } catch (e) {
      setSt((s) => landed(s, owner, addrRef.current, failed(e), asked, askedRef.current))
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
        { decimals: i.decimals ?? 0, heardAt: a.heardAt, heardWall: a.heardWall, company: a.id, issuer: i.issuer, mint: i.mint, multiplier: i.multiplier, name: a.name, reference: a.reference.price, servedAt: a.servedAt, solReference: a.solReference, symbol: i.symbol },
        (until) => setSt((s) => (s.s === 'signing' ? { ...s, until } : s)),
      )
      setSt({ s: 'confirming', snap })
      setSt({ s: 'done', sig, status: await confirmSignature(sig) })
    } catch (e) {
      if (isFeeRise(e)) return void review(FEES_NOTE)
      if (needsNewQuote(e)) return void review('That quote was out of date. This is a new one. Check it, then approve.')
      setSt((s) => afterFail(s, e, failed(e)))
    }
  }

  const bought =
    past.length > 0 ? (
      <Receipt torn={false}>
        <Label>{`You already bought ${name}`}</Label>
        {past.map(({ l, o }) => (
          <Leader key={o.id + l.mint} label={shortDate(o.createdAt)} sub={`${l.symbol}, issued by ${asset.issuers.find((i) => i.mint === l.mint)?.issuer ?? 'another issuer'}`} value={sharesText(legShares(l)) ?? 'amount unknown'} />
        ))}
      </Receipt>
    ) : null
  const alerts = (
    <>
      {damaged ? <DamagedNotice /> : null}
      {unknown.map(({ l, o }) => (
        <UnknownLeg key={o.id} leg={l} noun="purchase" orderId={o.id} store={shelfStore} />
      ))}
      {inFlight && !damaged && !live && unknown.length === 0 ? <Notice title="A purchase of this stock is being confirmed" tone="ink">It finishes on its own. You can buy again when it is done.</Notice> : null}
    </>
  )
  // A version too old to buy is told so before anything about issuers: our service offers it none, which is not the company's doing. Where buying is refused that comes first.
  if (update && !blocked && !live)
    return (
      <View style={{ gap: 12 }}>
        {bought}
        {alerts}
        <UpdateNeeded />
      </View>
    )
  // No best issuer and nothing under way: no buy controls, but what was bought and what is unconfirmed stays in view.
  // Where buying is refused there are no amounts and no review: only what was bought, and what the last attempt said.
  if (!issuer || (blocked && !live))
    return (
      <View style={{ gap: 12 }}>
        {bought}
        {alerts}
        {st.s === 'error' ? <Notice title={st.title} tone="bad">{st.message}</Notice> : null}
      </View>
    )
  const shares = (outAmount: string) => sharesFromRaw(rawUiAmount(outAmount, issuer.decimals ?? 0), issuer.multiplier)

  const q = quote
  const cost = q?.cost ?? null
  const got = q ? shares(q.outAmount) : null
  const least = q?.minOut ? shares(q.minOut) : null
  const unwraps = cost?.unwrapsLamports ?? 0
  const paidSub = q && solReference && q.inputMint === SOL_MINT ? `about $${((Number(q.inAmount) / 1e9) * solReference.price).toFixed(2)}, never more than this` : 'never more than this'

  return (
    <View style={{ gap: 12 }}>
      <Serif accessibilityRole="header" style={{ fontSize: 22, fontWeight: '700' }}>{`Buy a little of ${name}`}</Serif>
      {bought}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {[0.1, 1, 5, 25].map((n) => (
          <Chip key={n} disabled={working} label={n < 1 ? `$${n.toFixed(2)}` : `$${n}`} on={amount === n} onPress={() => { setAmount(n); setSt({ s: 'idle' }) }} />
        ))}
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {(['USDC', 'SOL'] as const).map((c) => (
          <Chip key={c} disabled={working || (c === 'SOL' && solOff !== null)} label={`Pay with ${c}`} on={pay === c} onPress={() => { setPayWith(c); setSt({ s: 'idle' }) }} />
        ))}
      </View>
      {typeof solOff === 'string' ? <Mono style={{ color: p.mute, fontSize: 13 }}>{solOff}</Mono> : null}
      {fx ? <Mono style={{ color: p.mute, fontSize: 13 }}>{`$${amount} is about ${localMoney(amount, fx)} at the USDC rate today.`}</Mono> : null}

      {alerts}

      {q && cost ? (
        <Receipt torn={false}>
          <Label>Your purchase</Label>
          <Leader label="Token" sub={`issued by ${issuer.issuer}`} value={issuer.symbol} />
          <Leader strong label="You pay" sub={paidSub} value={amountPaid(q)} />
          <Leader label="You get about" sub={q.routePlan.map((r) => r.swapInfo.label).join(', ')} value={got === null ? 'unknown' : (sharesText(got) as string)} />
          <Leader strong label="Minimum you get" sub="The purchase fails rather than pay less than this" value={least === null ? 'unknown' : (leastText(least) as string)} />
          <Leader label="Network fee" value={solText(cost.feeLamports)} />
          <Leader
            label="Account rent"
            sub={cost.newAccounts ? `a one-time network cost to open ${cost.newAccounts} new account${cost.newAccounts > 1 ? 's' : ''} in your wallet. Stockpile does not return it` : 'no new accounts needed'}
            value={solText(cost.rentLamports)}
          />
          <Leader label="Price impact" value={(Number(q.priceImpactPct) * 100).toFixed(2) + '%'} />
        </Receipt>
      ) : null}

      <UnwrapConsent agreed={agreed} lamports={unwraps} onChange={setAgreed} />
      <SellConsent agreed={sellAgreed} mode={st.s === 'quoted' ? mode : null} onChange={setSellAgreed} />
      {st.s === 'quoted' && st.note ? <Notice title={st.note} tone="ink" /> : null}
      {st.s === 'signing' ? <WindowNotice noun="purchase" until={st.until} /> : null}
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

      {st.s === 'quoted' ? <IssuerDocs issuers={[issuer.issuer]} /> : null}
      {st.s === 'quoted' ? (
        <InkButton disabled={off || !st.q.cost || (unwraps > 0 && !agreed) || sellHeld(mode, sellAgreed)} hint="Opens your wallet to approve the purchase" label="Approve and buy" onPress={() => void buy(st.q, st.snap)} />
      ) : (
        <InkButton
          busy={st.s === 'quoting' || st.s === 'signing' || st.s === 'confirming'}
          disabled={off}
          label={st.s === 'quoting' ? 'Checking the route and fees' : st.s === 'signing' ? 'Opening your wallet' : st.s === 'confirming' ? 'Confirming on Solana' : wallet.account ? `Review $${amount < 1 ? amount.toFixed(2) : amount} of ${issuer.symbol}` : 'Connect wallet to review'}
          onPress={() => void review()}
        />
      )}
      {st.s === 'quoting' ? <CheckProgress at={null} /> : null}
      {st.s === 'quoted' ? <LineButton label="Back" onPress={() => setSt({ s: 'idle' })} /> : null}
      <Mono style={{ color: p.mute, fontSize: 12, lineHeight: 17 }}>
        Routed by Jupiter and approved in your wallet. A tokenized stock follows the company&apos;s share price, can lose value and may not carry voting rights. Not sold to residents of the US, India, the UK, Canada, Australia or other restricted countries.
      </Mono>
    </View>
  )
}
