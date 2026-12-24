import Ionicons from '@expo/vector-icons/Ionicons'
import { useQuery } from '@tanstack/react-query'
import { useMobileWallet } from '@wallet-ui/react-native-kit'
import { Button } from 'heroui-native/button'
import { Card } from 'heroui-native/card'
import { Chip } from 'heroui-native/chip'
import { useEffect, useState } from 'react'
import { ActivityIndicator, Image, Linking, Pressable, Text, useWindowDimensions, View } from 'react-native'

import { shelfApi, type Asset, type Issuer } from '@/features/shelf/data-access/shelf-api'
import { addToShelf, useShelf } from '@/features/shelf/data-access/shelf-store'
import { closeLabel, compactUsd, pct, usd } from '@/features/shelf/util/format'
import { rawUiAmount, sharePremium, sharePrice, sharesFromRaw } from '@/features/shelf/util/shares'
import {
  amountPaid,
  confirmSignature,
  executeBuy,
  quoteBuy,
  resumeShelfBuys,
  type PayWith,
  type Quote,
} from '@/features/shelf/util/buy'
import { CoinGeckoAttribution } from '@/features/shelf/ui/coingecko-attribution'
import { ExchangeCompare, Holders, LiveTape, SmartMoney, SolanaChart, TokenFacts } from '@/features/shelf/ui/insights'
import { Sparkline } from '@/features/shelf/ui/sparkline'
import { deviceCurrency, localMoney } from '@/features/shelf/util/currency'
import { Label, Mono, Serif, usePaper } from '@/features/basket/ui/paper'
import { displayName } from '@/features/basket/ui/names'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'
import { formatError } from '@/features/wallet/util/format-error'

export function ShelfFeatureAsset({ id }: { id: string }) {
  const asset = useQuery({ queryFn: () => shelfApi.asset(id), queryKey: ['asset', id], refetchInterval: 30_000 })
  const { width } = useWindowDimensions()
  const p = usePaper()
  const cur = deviceCurrency()
  const target = asset.data
    ? (asset.data.issuers.find((i) => i.mint === asset.data.best) ??
      asset.data.issuers.find((i) => sharePrice(i) && i.pool) ??
      null)
    : null
  const insights = useQuery({
    enabled: !!target,
    queryFn: () => shelfApi.insights(id, target!.mint, target!.pool, cur),
    queryKey: ['insights', id, target?.mint, cur],
    refetchInterval: 30_000,
  })
  const fx = insights.data?.fx.ok ? insights.data.fx.data : null

  if (asset.isPending)
    return (
      <ShellUiPage centered>
        <ActivityIndicator />
      </ShellUiPage>
    )
  if (asset.isError) {
    return (
      <ShellUiPage centered>
        <Text className="text-center text-muted">{formatError(asset.error)}</Text>
        <Button variant="outline" onPress={() => void asset.refetch()}>
          Retry
        </Button>
      </ShellUiPage>
    )
  }
  const a = asset.data
  const best = a.issuers.find((i) => i.mint === a.best) ?? null
  const up = (a.reference.change24hPct ?? 0) >= 0

  return (
    <ShellUiPage>
      <View className="flex-row items-center gap-3">
        {a.image ? <Image source={{ uri: a.image }} style={{ width: 48, height: 48, borderRadius: 24 }} /> : null}
        <View className="flex-1">
          <Serif style={{ fontSize: 26, fontWeight: '700' }}>{displayName(a.id, a.name)}</Serif>
          <Text className="text-sm text-muted">
            {a.symbol} · tokenized by {a.issuerCountAllChains} issuers, {a.issuers.length} on Solana
          </Text>
        </View>
      </View>

      <View className="gap-1">
        <Mono style={{ fontSize: 34, fontWeight: '800' }}>{usd(a.reference.price)}</Mono>
        {fx && a.reference.price ? (
          <Text className="text-base text-muted">
            {localMoney(a.reference.price, fx)} in your currency, USDC at {fx.cur} {fx.rate.toFixed(2)}
          </Text>
        ) : null}
        <Text className={up ? 'text-base text-success' : 'text-base text-danger'}>
          {pct(a.reference.change24hPct)} today · {pct(a.reference.change7dPct)} 7d
        </Text>
      </View>
      <Sparkline color={up ? p.good : p.bad} height={72} markAt={a.close?.at} points={a.chart} width={width - 32} />

      <SessionStrip asset={a} best={best} />
      <Verdict asset={a} best={best} />
      {target ? <SolanaChart insights={insights.data} issuer={target} width={width - 32} /> : null}
      {target ? <ExchangeCompare insights={insights.data} issuer={target} /> : null}
      {target ? <LiveTape insights={insights.data} symbol={target.symbol} /> : null}
      <Holders insights={insights.data} />
      {target ? <SmartMoney insights={insights.data} symbol={target.symbol} /> : null}

      <View className="gap-2">
        <Label>Every {a.symbol} on Solana</Label>
        {a.issuers.map((i) => (
          <IssuerRow key={i.mint} isBest={i.mint === a.best} issuer={i} minLiquidity={a.minLiquidityUsd} />
        ))}
      </View>

      {best ? <BuyPanel asset={a} fx={fx} issuer={best} /> : null}
      <TokenFacts insights={insights.data} />
      <ShelfButton asset={a} />
      <CoinGeckoAttribution />
    </ShellUiPage>
  )
}

function SessionStrip({ asset, best }: { asset: Asset; best: Issuer | null }) {
  if (!asset.session) return null
  if (asset.session === 'OPEN') {
    return (
      <Chip className="self-start" color="success" variant="soft">
        NYSE open · tokens track the live stock
      </Chip>
    )
  }
  return (
    <Card className="gap-1 p-4">
      <View className="flex-row items-center gap-2">
        <Ionicons color="#F2B91B" name="moon" size={16} />
        <Text className="font-semibold text-foreground">Wall Street is closed. Solana is open.</Text>
      </View>
      {asset.close ? (
        <Text className="text-sm text-muted">
          Tokenized {asset.symbol} has moved {pct(asset.close.movePct)} since the {closeLabel(asset.close.at)} close (
          {usd(asset.close.price)}). You can buy it right now, hours before any broker opens.
        </Text>
      ) : null}
    </Card>
  )
}

function Verdict({ asset, best }: { asset: Asset; best: Issuer | null }) {
  const skipped = asset.issuers.filter((i) => i.mint !== asset.best && sharePrice(i))
  const priciest = skipped.reduce<Issuer | null>(
    (m, i) => ((sharePremium(i) ?? -1e9) > (m ? (sharePremium(m) ?? -1e9) : -1e9) ? i : m),
    null,
  )
  return (
    <Card className="gap-2 border border-success/40 p-4">
      <Label>Stockpile verdict</Label>
      {best ? (
        <Text className="text-base text-foreground">
          Buy <Text className="font-bold">{best.symbol}</Text> from {best.issuer}:{' '}
          {sharePrice(best) != null ? `${usd(sharePrice(best))} a share, ` : ''}
          {sharePremium(best) != null ? `${pct(sharePremium(best))} vs the all-issuer price, ` : ''}
          {compactUsd(best.liquidityUsd)} in pools
          {best.priceImpactPct != null ? `, ${best.priceImpactPct.toFixed(2)}% impact on $5` : ''}.
        </Text>
      ) : (
        <Text className="text-base text-foreground">
          No Solana version of {asset.name} has {compactUsd(asset.minLiquidityUsd)} of liquidity and a live Jupiter
          route. Holding off is the call.
        </Text>
      )}
      {priciest && (sharePremium(priciest) ?? 0) > 0.5 ? (
        <Text className="text-sm text-muted">
          Skip {priciest.issuer}: {pct(sharePremium(priciest))} above the all-issuer price with{' '}
          {compactUsd(priciest.liquidityUsd)} of liquidity.
        </Text>
      ) : null}
    </Card>
  )
}

function IssuerRow({ issuer: i, isBest, minLiquidity }: { issuer: Issuer; isBest: boolean; minLiquidity: number }) {
  const price = sharePrice(i)
  const premium = sharePremium(i)
  const status = !price
    ? i.multiplier == null
      ? 'Share ratio unreadable'
      : 'No onchain price'
    : i.liquidityUsd < minLiquidity
      ? 'Too thin'
      : i.routable
        ? 'Jupiter route'
        : 'No route'
  return (
    <View
      className={`flex-row items-center gap-3 rounded-2xl px-4 py-3 ${isBest ? 'bg-success/10' : 'border border-border bg-surface'}`}
    >
      <View className="flex-1">
        <Text className="font-semibold text-foreground">
          {i.symbol} <Text className="font-normal text-muted">· {i.issuer}</Text>
        </Text>
        <Text className="text-xs text-muted">
          {compactUsd(i.liquidityUsd)} liquidity · {compactUsd(i.volume24hUsd)} 24h vol · {status}
        </Text>
      </View>
      <View className="items-end">
        <Text className="font-semibold text-foreground">{usd(price)}</Text>
        {premium != null ? (
          <Text className={premium > 0.5 ? 'text-xs text-danger' : 'text-xs text-muted'}>{pct(premium)}</Text>
        ) : null}
      </View>
    </View>
  )
}

type BuyState =
  | { s: 'idle' }
  | { s: 'quoting' }
  | { s: 'quoted'; q: Quote }
  | { s: 'signing'; q: Quote }
  | { s: 'confirming'; sig: string }
  | { s: 'done'; sig: string; status: string }
  | { s: 'error'; message: string }

function BuyPanel({ asset, issuer, fx }: { asset: Asset; issuer: Issuer; fx: { cur: string; rate: number } | null }) {
  const wallet = useMobileWallet()
  const [amount, setAmount] = useState(1)
  const [payWith, setPayWith] = useState<PayWith>('USDC')
  const [st, setSt] = useState<BuyState>({ s: 'idle' })
  useEffect(() => void resumeShelfBuys().catch(() => undefined), [])
  const decimals = issuer.decimals ?? 0
  const shares = (outAmount: string) => sharesFromRaw(rawUiAmount(outAmount, decimals), issuer.multiplier)

  async function getQuote() {
    try {
      setSt({ s: 'quoting' })
      setSt({ s: 'quoted', q: await quoteBuy(amount, payWith, issuer.mint) })
    } catch (e) {
      setSt({ s: 'error', message: formatError(e) })
    }
  }

  async function buy(q: Quote) {
    try {
      // connect() resolves the fresh account; wallet.account in this closure is still the pre-connect value.
      const account = wallet.account ?? (await wallet.connect())
      setSt({ s: 'signing', q })
      const sig = await executeBuy(wallet, account.address, q, {
        name: asset.name,
        symbol: issuer.symbol,
        decimals,
        multiplier: issuer.multiplier,
        reference: asset.reference.price,
      })
      setSt({ s: 'confirming', sig })
      setSt({ s: 'done', sig, status: await confirmSignature(sig) })
    } catch (e) {
      setSt({ s: 'error', message: formatError(e) })
    }
  }

  const busy = st.s === 'quoting' || st.s === 'signing' || st.s === 'confirming'
  return (
    <Card className="gap-3 p-4">
      <Text className="text-lg font-bold text-foreground">Buy a little of {displayName(asset.id, asset.name)}</Text>
      <View className="flex-row gap-2">
        {[0.1, 1, 5, 25].map((n) => (
          <Chip
            key={n}
            color={amount === n ? 'accent' : 'default'}
            onPress={() => {
              setAmount(n)
              setSt({ s: 'idle' })
            }}
            variant={amount === n ? 'primary' : 'secondary'}
          >
            {n < 1 ? `$${n.toFixed(2)}` : `$${n}`}
          </Chip>
        ))}
        <View className="flex-1" />
        {(['USDC', 'SOL'] as const).map((p) => (
          <Chip
            key={p}
            color={payWith === p ? 'accent' : 'default'}
            onPress={() => {
              setPayWith(p)
              setSt({ s: 'idle' })
            }}
            variant={payWith === p ? 'primary' : 'secondary'}
          >
            {p}
          </Chip>
        ))}
      </View>

      {fx ? (
        <Text className="text-sm text-muted">
          ${amount} is about {localMoney(amount, fx)} at the USDC rate today.
        </Text>
      ) : null}
      {st.s === 'quoted' || st.s === 'signing' ? (
        <Text className="text-sm font-bold text-foreground">You pay {amountPaid(st.q)}.</Text>
      ) : null}
      {st.s === 'quoted' || st.s === 'signing' ? (
        <Text className="text-sm text-muted">
          {shares(st.q.outAmount) != null
            ? `You get ${shares(st.q.outAmount)!.toFixed(5)} ${issuer.symbol} shares via`
            : 'Route:'}{' '}
          {st.q.routePlan.map((r) => r.swapInfo.label).join(' → ')}, {(Number(st.q.priceImpactPct) * 100).toFixed(2)}%
          price impact.
        </Text>
      ) : null}
      {st.s === 'confirming' ? <Text className="text-sm text-muted">Sent. Waiting for Solana to confirm…</Text> : null}
      {st.s === 'done' ? (
        <Pressable onPress={() => void Linking.openURL(`https://solscan.io/tx/${st.sig}`)}>
          <Text className="text-sm text-success">Bought. Swap {st.status} onchain. View on Solscan</Text>
        </Pressable>
      ) : null}
      {st.s === 'error' ? <Text className="text-sm text-danger">{st.message}</Text> : null}
      {wallet.account ? (
        <Text selectable className="text-xs text-muted">
          Paying from {wallet.account.address}
        </Text>
      ) : null}

      {st.s === 'quoted' ? (
        <Button onPress={() => void buy(st.q)}>
          {wallet.account ? `Sign and buy ${issuer.symbol}` : 'Connect wallet and buy'}
        </Button>
      ) : (
        <Button isDisabled={busy} onPress={() => void getQuote()}>
          {busy
            ? st.s === 'quoting'
              ? 'Getting best route…'
              : 'Waiting for wallet…'
            : `Buy $${amount < 1 ? amount.toFixed(2) : amount} of ${issuer.symbol}`}
        </Button>
      )}
      <Text className="text-xs text-muted">
        Routed by Jupiter and approved in your wallet. A tokenized stock follows the company&apos;s share price, can
        lose value and may not carry voting rights. Not available to US persons.
      </Text>
    </Card>
  )
}

function ShelfButton({ asset }: { asset: Asset }) {
  const items = useShelf()
  const onShelf = items.some((i) => i.assetId === asset.id)
  if (onShelf) return null
  return (
    <Button
      variant="outline"
      onPress={() =>
        addToShelf({
          assetId: asset.id,
          brand: null,
          code: null,
          company: asset.name,
          image: asset.image,
          priceAtScan: asset.reference.price,
          product: null,
          symbol: asset.symbol,
        })
      }
    >
      Put {asset.name} on my shelf
    </Button>
  )
}
