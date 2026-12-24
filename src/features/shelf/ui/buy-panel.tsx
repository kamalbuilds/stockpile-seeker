import { useMobileWallet } from '@wallet-ui/react-native-kit'
import { useEffect, useState } from 'react'
import { Linking, View } from 'react-native'

import { WindowNotice } from '@/features/basket/ui/approval-window'
import { Chip, InkButton, LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { DamagedNotice } from '@/features/basket/ui/damaged-notice'
import { FEES_NOTE, feesRose, feesRoseOver, solText } from '@/features/basket/ui/fees'
import { sharesText } from '@/features/basket/ui/legs'
import { displayName } from '@/features/basket/ui/names'
import { Label, Leader, Mono, Receipt, Serif, usePaper } from '@/features/basket/ui/paper'
import { isUnknown, UnknownLeg } from '@/features/basket/ui/unknown-leg'
import { isPending } from '@/features/basket/util/order'
import type { Asset, Issuer } from '@/features/shelf/data-access/shelf-api'
import { amountPaid, confirmSignature, executeBuy, quoteBuy, resumeShelfBuys, shelfStore, type PayWith, type Quote } from '@/features/shelf/util/buy'
import { localMoney } from '@/features/shelf/util/currency'
import { rawUiAmount, sharesFromRaw } from '@/features/shelf/util/shares'
import { formatError } from '@/features/wallet/util/format-error'

import { buyCost, type BuyCost } from './buy-cost'

type BuyState =
  | { s: 'idle' }
  | { s: 'quoting' }
  | { s: 'quoted'; q: Quote; cost: BuyCost; note?: string }
  | { s: 'signing'; q: Quote; cost: BuyCost; until?: number }
  | { s: 'confirming' }
  | { s: 'done'; sig: string; status: string }
  | { s: 'error'; message: string }

// The saved single buys have no change feed, so the screen looks again while it is open.
function useShelfBuys() {
  const [orders, setOrders] = useState(() => shelfStore.all())
  useEffect(() => {
    const t = setInterval(() => setOrders(shelfStore.all()), 2000)
    return () => clearInterval(t)
  }, [])
  return orders
}

export function BuyPanel({ asset, issuer, fx }: { asset: Asset; issuer: Issuer; fx: { cur: string; rate: number } | null }) {
  const p = usePaper()
  const wallet = useMobileWallet()
  const [amount, setAmount] = useState(1)
  const [payWith, setPayWith] = useState<PayWith>('USDC')
  const [st, setSt] = useState<BuyState>({ s: 'idle' })
  useEffect(() => void resumeShelfBuys().catch(() => undefined), [])
  const decimals = issuer.decimals ?? 0
  const shares = (outAmount: string) => sharesFromRaw(rawUiAmount(outAmount, decimals), issuer.multiplier)
  const name = displayName(asset.id, asset.name)

  const mine = useShelfBuys().flatMap((o) => o.legs.filter((l) => l.mint === issuer.mint).map((l) => ({ l, o })))
  const live = st.s === 'signing' || st.s === 'confirming'
  const unknown = live ? [] : mine.filter((x) => isUnknown(x.l))
  const inFlight = mine.some((x) => isPending(x.l))
  const damaged = shelfStore.damaged?.() ?? false
  const off = damaged || inFlight

  async function review(note?: string) {
    try {
      setSt({ s: 'quoting' })
      const account = wallet.account ?? (await wallet.connect())
      const q = await quoteBuy(amount, payWith, issuer.mint)
      setSt({ cost: await buyCost(account.address, q), note, q, s: 'quoted' })
    } catch (e) {
      setSt({ message: formatError(e), s: 'error' })
    }
  }

  async function buy(q: Quote, cost: BuyCost) {
    try {
      const account = wallet.account ?? (await wallet.connect())
      setSt({ cost, q, s: 'signing' })
      const now = await buyCost(account.address, q)
      if (feesRoseOver(cost.feeLamports + cost.rentLamports, now.feeLamports + now.rentLamports)) return void review(FEES_NOTE)
      const sig = await executeBuy(wallet, account.address, q, {
        name: asset.name,
        symbol: issuer.symbol,
        decimals,
        multiplier: issuer.multiplier,
        reference: asset.reference.price,
      })
      setSt({ s: 'confirming' })
      setSt({ s: 'done', sig, status: await confirmSignature(sig) })
    } catch (e) {
      if (feesRose(e)) return void review(FEES_NOTE)
      setSt({ message: formatError(e), s: 'error' })
    }
  }

  const reviewing = st.s === 'quoted' || st.s === 'signing'
  const q = reviewing ? st.q : null
  const cost = reviewing ? st.cost : null
  const got = q ? shares(q.outAmount) : null

  return (
    <View style={{ gap: 12 }}>
      <Serif accessibilityRole="header" style={{ fontSize: 22, fontWeight: '700' }}>{`Buy a little of ${name}`}</Serif>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {[0.1, 1, 5, 25].map((n) => (
          <Chip key={n} label={n < 1 ? `$${n.toFixed(2)}` : `$${n}`} on={amount === n} onPress={() => { setAmount(n); setSt({ s: 'idle' }) }} />
        ))}
      </View>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {(['USDC', 'SOL'] as const).map((c) => (
          <Chip key={c} label={`Pay with ${c}`} on={payWith === c} onPress={() => { setPayWith(c); setSt({ s: 'idle' }) }} />
        ))}
      </View>
      {fx ? <Mono style={{ color: p.mute, fontSize: 13 }}>{`$${amount} is about ${localMoney(amount, fx)} at the USDC rate today.`}</Mono> : null}

      {damaged ? <DamagedNotice /> : null}
      {unknown.map(({ l, o }) => (
        <UnknownLeg key={o.id} leg={l} noun="purchase" orderId={o.id} store={shelfStore} />
      ))}
      {inFlight && !damaged && !live && unknown.length === 0 ? <Notice title="A purchase of this stock is being confirmed" tone="ink">It finishes on its own. You can buy again when it is done.</Notice> : null}

      {q && cost ? (
        <Receipt torn={false}>
          <Label>Your purchase</Label>
          <Leader strong label="You pay" sub="never more than this" value={amountPaid(q)} />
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

      {st.s === 'quoted' && st.note ? <Notice title={st.note} tone="ink" /> : null}
      {st.s === 'signing' && st.until ? <WindowNotice noun="purchase" onAgain={() => void review('Check the numbers again, then approve.')} until={st.until} /> : null}
      {st.s === 'confirming' ? <Notice title="Sent" tone="ink">Waiting for Solana to confirm it. It is not bought until then.</Notice> : null}
      {st.s === 'done' ? (
        <View style={{ gap: 4 }}>
          <Notice title="Bought and in your wallet" tone="good">{`The swap ${st.status} on Solana.`}</Notice>
          <TextAction label="View on Solscan" onPress={() => void Linking.openURL(`https://solscan.io/tx/${st.sig}`)} />
        </View>
      ) : null}
      {st.s === 'error' ? <Notice title="Not bought" tone="bad">{st.message}</Notice> : null}
      {wallet.account ? <Mono selectable style={{ color: p.mute, fontSize: 12 }}>{`Paying from ${wallet.account.address}`}</Mono> : null}

      {st.s === 'quoted' ? (
        <InkButton disabled={off} hint="Opens your wallet to approve the purchase" label="Approve and buy" onPress={() => void buy(st.q, st.cost)} />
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
