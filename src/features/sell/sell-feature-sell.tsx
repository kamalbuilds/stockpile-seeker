import { useQuery } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Linking, Share, TextInput, View } from 'react-native'
import { useMobileWallet } from '@wallet-ui/react-native-kit'

import type { Order, OrderLeg } from '@/features/basket/data-access/basket-orders'
import { WindowNotice } from '@/features/basket/ui/approval-window'
import { Chip, InkButton, LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { FEES_NOTE, solText } from '@/features/basket/ui/fees'
import { marketClosed } from '@/features/basket/ui/market'
import { dayLabel, toCents, usdc } from '@/features/basket/ui/money'
import { Label, Leader, Mono, Receipt, Serif, Stamp, usePaper, type Tone } from '@/features/basket/ui/paper'
import { legShares, sharesText, solscanUrl } from '@/features/basket/ui/legs'
import { isUnknown, UnknownLeg } from '@/features/basket/ui/unknown-leg'
import { CheckProgress } from '@/features/basket/ui/check-progress'
import { UpdateNote, useUpdateNeeded } from '@/features/basket/ui/update-needed'
import { UnwrapConsent, useUnwrapAgreed } from '@/features/basket/ui/unwrap-consent'
import { rawUiAmount, sharesFromRaw } from '@/features/shelf/util/shares'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'
import { formatError } from '@/features/wallet/util/format-error'

import { readHolding, readReference } from './data-access/holding'
import { resumeSells, sellStore, useSells } from './data-access/sell-orders'
import { gapLevel, hasPendingSale } from './util/sell-math'
import { NoRoute, quoteSale, SaleFeeRise, sellToken, type Portion, type SaleQuote } from './util/sell'

type Choice = 25 | 50 | 100 | 'dollars'

type Review =
  | { s: 'idle' }
  | { s: 'quoting' }
  | { s: 'quoted'; q: SaleQuote; portion: Portion; note?: string }
  | { s: 'signing'; q: SaleQuote; portion: Portion; until?: number }
  | { s: 'noroute' }
  | { s: 'error'; message: string }

// A review older than this is rebuilt before the wallet is asked.
const FRESH_MS = 30_000

const STATUS: Record<OrderLeg['status'], { text: string; tone: Tone }> = {
  confirmed: { text: 'SOLD', tone: 'good' },
  expired: { text: 'NOT SOLD', tone: 'bad' },
  failed: { text: 'NOT SOLD', tone: 'bad' },
  sent: { text: 'CONFIRMING', tone: 'warn' },
  signed: { text: 'SENDING', tone: 'warn' },
}

const lamportsUsd = (lamports: number, solUsdMicros: number) => (lamports * solUsdMicros) / 1e9

function Sale({ order }: { order: Order }) {
  const p = usePaper()
  const leg = order.legs[0]
  const unknown = isUnknown(leg)
  const word = unknown ? { text: 'NOT CONFIRMED', tone: 'warn' as Tone } : STATUS[leg.status]
  const shares = sharesText(legShares(leg))
  return (
    <Receipt torn={false}>
      <Label>{dayLabel(order.createdAt)}</Label>
      <Stamp text={word.text} tone={word.tone} />
      <Leader label={leg.name} sub={shares ?? undefined} value={usdc(leg.micros)} />
      {leg.status === 'failed' || leg.status === 'expired' ? (
        <Mono style={{ color: p.mute, fontSize: 13, lineHeight: 19 }}>Nothing was sold. Your tokens are still in your wallet.</Mono>
      ) : null}
      {!unknown && (leg.status === 'sent' || leg.status === 'signed') ? (
        <Mono style={{ color: p.mute, fontSize: 13, lineHeight: 19 }}>Sent to Solana. This page updates when it lands, even if you close the app.</Mono>
      ) : null}
      {solscanUrl(leg) ? <TextAction label="View on Solscan" onPress={() => void Linking.openURL(solscanUrl(leg)!)} /> : null}
    </Receipt>
  )
}

export function SellFeatureSell({ mint, id }: { mint: string; id: string | null }) {
  const p = usePaper()
  const wallet = useMobileWallet()
  const sells = useSells()
  const [choice, setChoice] = useState<Choice>(100)
  const [text, setText] = useState('')
  const [review, setReview] = useState<Review>({ s: 'idle' })
  const attempt = useRef(0)
  const owner = wallet.account?.address ?? null
  const mine = sells.filter((o) => o.legs.some((l) => l.mint === mint))
  const inFlight = hasPendingSale(mine, mint, owner ?? undefined)
  const quoted = review.s === 'quoted' || review.s === 'signing' ? review.q : null
  const [agreed, setAgreed] = useUnwrapAgreed(quoted)
  const [now] = useState(() => Date.now())
  const closed = marketClosed(now)
  const update = useUpdateNeeded()

  const ref = useQuery({
    enabled: !!owner,
    queryFn: () => readReference(owner as string, mint, id),
    queryKey: ['sell-reference', owner, mint, id],
    staleTime: 60_000,
  })
  const holding = useQuery({
    enabled: !!owner,
    queryFn: () => readHolding(owner as string, mint),
    queryKey: ['sell-holding', owner, mint],
    staleTime: 15_000,
  })

  useEffect(() => {
    void resumeSells().catch(() => undefined)
  }, [])

  const settled = mine.map((o) => o.legs[0].status).join()
  useEffect(() => {
    if (owner) void holding.refetch()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settled])

  const cents = toCents(text)
  const portion: Portion | null =
    choice === 'dollars' ? (cents === null ? null : { kind: 'dollars', micros: BigInt(cents) * 10_000n }) : { kind: 'percent', percent: choice }
  const name = ref.data?.name ?? holding.data?.mint.slice(0, 4) ?? 'this token'
  const h = holding.data
  const held = h ? sharesFromRaw(rawUiAmount(h.balance, h.decimals), h.multiplier) : null
  const heldWorth = held !== null && ref.data?.price ? held * ref.data.price : null

  async function quote(note?: string, again?: Portion) {
    const want = again ?? portion
    if (!want) return
    attempt.current++
    try {
      setReview({ s: 'quoting' })
      const account = wallet.account ?? (await wallet.connect())
      const q = await quoteSale(account.address, mint, ref.data ?? { assetId: null, name: null, price: null, symbol: null }, want, wallet)
      setReview({ note, portion: want, q, s: 'quoted' })
    } catch (e) {
      setReview(e instanceof NoRoute ? { s: 'noroute' } : { message: formatError(e), s: 'error' })
    }
  }

  async function approve(q: SaleQuote, want: Portion) {
    if (Date.now() - q.at > FRESH_MS) return quote('Prices were refreshed. Check the new numbers, then approve.', want)
    const mine = ++attempt.current
    try {
      setReview({ portion: want, q, s: 'signing' })
      await sellToken(agreed ? { ...q, unwrapOk: true } : q, wallet, (until) => setReview((r) => (r.s === 'signing' ? { ...r, until } : r)))
      if (mine === attempt.current) setReview({ s: 'idle' })
    } catch (e) {
      if (mine !== attempt.current) return
      if (e instanceof SaleFeeRise) return void quote(FEES_NOTE, want)
      setReview({ message: formatError(e), s: 'error' })
    }
  }

  const reviewing = review.s === 'quoted' || review.s === 'signing'
  const q = reviewing ? review.q : null
  const gap = q ? gapLevel(q.lossPct) : null
  const approveOff = !!q && (q.lamports < q.feeLamports + q.rentLamports || (q.unwrapsLamports > 0 && !agreed))

  return (
    <ShellUiPage>
      <View style={{ gap: 4 }}>
        <Mono style={{ color: p.mute, fontSize: 12, letterSpacing: 1.6, textTransform: 'uppercase' }}>Sell for USDC</Mono>
        <Serif accessibilityRole="header" style={{ fontSize: 30, fontWeight: '700' }}>{`Sell ${name}`}</Serif>
        {h && h.balance !== 0n ? (
          <Mono style={{ color: p.mute, fontSize: 13 }}>
            {held !== null ? `Your tokens follow ${sharesText(held)}${heldWorth !== null ? `, about ${usdc(heldWorth * 1e6)}` : ''}.` : 'You hold this token.'}
          </Mono>
        ) : null}
      </View>

      {closed ? (
        <Notice title="The stock market is closed" tone="warn">
          US stocks do not trade on weekends and exchange holidays, so a tokenized share can price differently from the real share until the market opens. You can sell any day.
        </Notice>
      ) : null}

      {update ? <UpdateNote sale /> : null}
      {!owner ? (
        <InkButton label="Connect wallet" onPress={() => void wallet.connect().catch((e) => setReview({ message: formatError(e), s: 'error' }))} />
      ) : holding.isError && !h ? (
        <View style={{ gap: 8 }}>
          <Notice title="Could not read your balance" tone="bad">{formatError(holding.error)}</Notice>
          <LineButton label="Try again" onPress={() => void holding.refetch()} />
        </View>
      ) : inFlight && review.s !== 'signing' ? (
        mine.some((o) => isUnknown(o.legs[0])) ? null : (
          <Notice title="A sale of this token is in progress" tone="warn">It finishes on its own. Close the app if you like, it picks up again when you open it.</Notice>
        )
      ) : h && h.balance === 0n ? (
        <Notice title="Nothing to sell" tone="ink">
          {`This wallet holds none of ${name}. If you bought it with another wallet, connect that one. Otherwise there is nothing here to sell.`}
        </Notice>
      ) : (
        <View style={{ gap: 14 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {([25, 50, 100] as const).map((c) => (
              <Chip key={c} label={c === 100 ? 'All' : c + '%'} on={choice === c} onPress={() => { setChoice(c); setReview({ s: 'idle' }) }} />
            ))}
            <Chip label="A dollar amount" on={choice === 'dollars'} onPress={() => { setChoice('dollars'); setReview({ s: 'idle' }) }} />
          </View>
          {choice === 'dollars' ? (
            <View style={{ gap: 6 }}>
              <View style={{ alignItems: 'center', flexDirection: 'row', gap: 8 }}>
                <Mono style={{ color: p.mute, fontSize: 16 }}>$</Mono>
                <TextInput
                  accessibilityLabel="Dollars of USDC to receive"
                  inputMode="decimal"
                  onChangeText={(t) => { setText(t); setReview({ s: 'idle' }) }}
                  placeholder="0.00"
                  placeholderTextColor={p.mute}
                  style={{ borderColor: p.rule, borderRadius: 10, borderWidth: 1, color: p.ink, flex: 1, fontSize: 22, minHeight: 52, paddingHorizontal: 12 }}
                  value={text}
                />
              </View>
              {text && cents === null ? <Mono style={{ color: p.bad, fontSize: 13 }}>Enter an amount above zero, like 12.50.</Mono> : null}
            </View>
          ) : null}

          {reviewing && q ? (
            <Receipt>
              <Label>Your sale</Label>
              <Leader
                label="Selling"
                strong
                sub={q.all ? 'everything you hold' : undefined}
                value={q.shares !== null ? sharesText(q.shares)! : q.all ? 'All' : choice === 'dollars' ? 'By amount' : choice + '%'}
              />
              <Leader label="You receive about" sub="USDC, into your own wallet" value={usdc(Number(q.outAmount))} />
              <Leader strong label="Minimum you receive" sub="The sale fails rather than pay less than this" value={usdc(Math.floor(Number(q.minOut) / 1e4) * 1e4)} />
              <Leader
                label="Network fee"
                sub={q.solUsdMicros === null ? undefined : solText(q.feeLamports)}
                value={q.solUsdMicros === null ? solText(q.feeLamports) : usdc(lamportsUsd(q.feeLamports, q.solUsdMicros))}
              />
              {q.rentLamports > 0 ? (
                <Leader
                  label="Account rent"
                  sub={`${q.solUsdMicros === null ? '' : solText(q.rentLamports) + ', '}a one-time network cost to open ${q.newAccounts} new account${q.newAccounts > 1 ? 's' : ''} in your wallet, for USDC or for a token the sale passes through. Stockpile does not return it`}
                  value={q.solUsdMicros === null ? solText(q.rentLamports) : usdc(lamportsUsd(q.rentLamports, q.solUsdMicros))}
                />
              ) : null}
              <Leader label="Price impact" value={q.priceImpactPct === null ? 'unknown' : q.priceImpactPct.toFixed(2) + '%'} />
              <Leader
                label="Reference price"
                sub={q.referencePrice === null ? 'not available right now, so the sale was not compared' : 'per share, market-wide'}
                value={q.referencePrice === null ? 'n/a' : '$' + q.referencePrice.toFixed(2)}
              />
            </Receipt>
          ) : null}

          {reviewing && q && q.lossPct !== null && (gap === 'warn' || gap === 'strong') ? (
            <Notice title={`You would get ${q.lossPct.toFixed(1)}% less than the reference price`} tone={gap === 'strong' ? 'bad' : 'warn'}>
              {gap === 'strong'
                ? 'This is a large gap. The token trades well below the stock price right now, or the quote is off. You can still sell, but waiting for a better price may pay more.'
                : 'This token trades below the stock price right now. You can still sell, or wait for a better price.'}
            </Notice>
          ) : null}
          {reviewing && q && gap === 'unknown' ? (
            <Notice title="This price was not compared with a reference" tone="warn">
              No reference price is available right now. The minimum you receive above is still enforced.
            </Notice>
          ) : null}
          {review.s === 'signing' ? <WindowNotice noun="sale" until={review.until} /> : null}
          {review.s === 'quoted' && review.note ? <Notice title={review.note} tone="ink" /> : null}
          {q && q.lamports < q.feeLamports + q.rentLamports ? (
            <Notice title="Not enough SOL for the fee" tone="bad">{`You have ${solText(q.lamports)} and the fee and rent need ${solText(q.feeLamports + q.rentLamports)}.`}</Notice>
          ) : null}
          {q ? <UnwrapConsent agreed={agreed} lamports={q.unwrapsLamports} noun="sale" onChange={setAgreed} /> : null}
          {review.s === 'error' ? <Notice title="Not sold" tone="bad">{review.message}</Notice> : null}
          {review.s === 'noroute' ? (
            <View style={{ gap: 8 }}>
              <Notice title="No route to sell this token" tone="bad">
                Nothing can turn this token into USDC right now. It stays safe in your wallet. Try again later, or use its address to sell elsewhere.
              </Notice>
              <Mono selectable style={{ fontSize: 13, lineHeight: 19 }}>{mint}</Mono>
              <LineButton label="Copy or share the token address" onPress={() => void Share.share({ message: mint })} />
            </View>
          ) : null}

          {reviewing && q ? (
            <InkButton
              busy={review.s === 'signing'}
              disabled={approveOff}
              hint="Opens your wallet to approve the sale"
              label={review.s === 'signing' ? 'Waiting for your wallet' : 'Approve and sell'}
              onPress={() => void approve(q, review.portion)}
            />
          ) : (
            <InkButton
              busy={review.s === 'quoting'}
              disabled={portion === null || !!h && h.balance === 0n}
              label={review.s === 'quoting' ? 'Pricing your sale' : 'Review sale'}
              onPress={() => void quote()}
            />
          )}
          {review.s === 'quoting' || (review.s === 'signing' && !review.until) ? <CheckProgress at={null} /> : null}
          {reviewing ? <LineButton disabled={review.s === 'signing'} label="Back" onPress={() => setReview({ s: 'idle' })} /> : null}
        </View>
      )}

      {mine.length > 0 ? (
        <View style={{ gap: 12 }}>
          <Label>Your sales of this token</Label>
          {mine.slice(0, 5).map((o) => (
            <View key={o.id} style={{ gap: 8 }}>
              <Sale order={o} />
              {isUnknown(o.legs[0]) && review.s !== 'signing' ? <UnknownLeg leg={o.legs[0]} noun="sale" orderId={o.id} store={sellStore} /> : null}
            </View>
          ))}
        </View>
      ) : null}
      <Serif style={{ color: p.mute, fontSize: 12 }}>The USDC lands in your own wallet. Stockpile never holds it.</Serif>
    </ShellUiPage>
  )
}
