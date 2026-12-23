import Ionicons from '@expo/vector-icons/Ionicons'
import { useQuery } from '@tanstack/react-query'
import { useMobileWallet } from '@wallet-ui/react-native-kit'
import { Button } from 'heroui-native/button'
import { Card } from 'heroui-native/card'
import { Chip } from 'heroui-native/chip'
import { useState } from 'react'
import { ActivityIndicator, Image, Linking, Pressable, Text, useWindowDimensions, View } from 'react-native'

import { shelfApi, type Asset, type Insights, type Issuer } from '@/features/shelf/data-access/shelf-api'
import { addToShelf, useShelf } from '@/features/shelf/data-access/shelf-store'
import { closeLabel, compactUsd, pct, usd } from '@/features/shelf/util/format'
import { rawUiAmount, sharePremium, sharePrice, sharesFromRaw } from '@/features/shelf/util/shares'
import { confirmSignature, executeBuy, quoteBuy, type PayWith, type Quote } from '@/features/shelf/util/buy'
import { CoinGeckoAttribution } from '@/features/shelf/ui/coingecko-attribution'
import { ExchangeCompare, Holders, LiveTape, SmartMoney, SolanaChart, TokenFacts } from '@/features/shelf/ui/insights'
import { Sparkline } from '@/features/shelf/ui/sparkline'
import { deviceCurrency, localMoney } from '@/features/shelf/util/currency'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'
import { formatError } from '@/features/wallet/util/format-error'

export function ShelfFeatureAsset({ id }: { id: string }) {
  const asset = useQuery({ queryFn: () => shelfApi.asset(id), queryKey: ['asset', id], refetchInterval: 30_000 })
  const { width } = useWindowDimensions()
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
        <Text className="text-center text-neutral-500">{formatError(asset.error)}</Text>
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
          <Text className="text-2xl font-bold text-neutral-900 dark:text-white">{a.name}</Text>
          <Text className="text-sm text-neutral-500">
            {a.symbol} · tokenized by {a.issuerCountAllChains} issuers, {a.issuers.length} on Solana
          </Text>
        </View>
      </View>

      <View className="gap-1">
        <Text className="text-4xl font-bold text-neutral-900 dark:text-white">{usd(a.reference.price)}</Text>
        {fx && a.reference.price ? (
          <Text className="text-base text-neutral-500">
            {localMoney(a.reference.price, fx)} in your currency, USDC at {fx.cur} {fx.rate.toFixed(2)}
          </Text>
        ) : null}
        <Text className={up ? 'text-base text-emerald-600' : 'text-base text-rose-500'}>
          {pct(a.reference.change24hPct)} today · {pct(a.reference.change7dPct)} 7d
        </Text>
      </View>
      <Sparkline
        color={up ? '#059669' : '#F43F5E'}
        height={72}
        markAt={a.close?.at}
        points={a.chart}
        width={width - 32}
      />

      <SessionStrip asset={a} best={best} />
      <Verdict asset={a} best={best} />
      {target ? <SolanaChart insights={insights.data} issuer={target} width={width - 32} /> : null}
      {target ? <ExchangeCompare insights={insights.data} issuer={target} /> : null}
      {target ? <LiveTape insights={insights.data} symbol={target.symbol} /> : null}
      <Holders insights={insights.data} />
      {target ? <SmartMoney insights={insights.data} symbol={target.symbol} /> : null}

      <View className="gap-2">
        <Text className="text-sm font-semibold uppercase tracking-wider text-neutral-500">
          Every {a.symbol} on Solana
        </Text>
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
        <Ionicons color="#F59E0B" name="moon" size={16} />
        <Text className="font-semibold text-neutral-900 dark:text-white">Wall Street is closed. Solana isn't.</Text>
      </View>
      {asset.close ? (
        <Text className="text-sm text-neutral-500">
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
    <Card className="gap-2 border border-emerald-500/40 p-4">
      <Text className="text-xs font-semibold uppercase tracking-wider text-emerald-600">Stockpile verdict</Text>
      {best ? (
        <Text className="text-base text-neutral-900 dark:text-white">
          Buy <Text className="font-bold">{best.symbol}</Text> from {best.issuer}:{' '}
          {sharePrice(best) != null ? `${usd(sharePrice(best))} a share, ` : ''}
          {sharePremium(best) != null ? `${pct(sharePremium(best))} vs the all-issuer price, ` : ''}
          {compactUsd(best.liquidityUsd)} in pools
          {best.priceImpactPct != null ? `, ${best.priceImpactPct.toFixed(2)}% impact on $5` : ''}.
        </Text>
      ) : (
        <Text className="text-base text-neutral-900 dark:text-white">
          No Solana version of {asset.name} has {compactUsd(asset.minLiquidityUsd)} of liquidity and a live Jupiter
          route. Holding off is the call.
        </Text>
      )}
      {priciest && (sharePremium(priciest) ?? 0) > 0.5 ? (
        <Text className="text-sm text-neutral-500">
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
      className={`flex-row items-center gap-3 rounded-2xl px-4 py-3 ${isBest ? 'bg-emerald-500/10' : 'bg-neutral-100 dark:bg-neutral-900'}`}
    >
      <View className="flex-1">
        <Text className="font-semibold text-neutral-900 dark:text-white">
          {i.symbol} <Text className="font-normal text-neutral-500">· {i.issuer}</Text>
        </Text>
        <Text className="text-xs text-neutral-500">
          {compactUsd(i.liquidityUsd)} liquidity · {compactUsd(i.volume24hUsd)} 24h vol · {status}
        </Text>
      </View>
      <View className="items-end">
        <Text className="font-semibold text-neutral-900 dark:text-white">{usd(price)}</Text>
        {premium != null ? (
          <Text className={premium > 0.5 ? 'text-xs text-rose-500' : 'text-xs text-neutral-500'}>{pct(premium)}</Text>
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
      const sig = await executeBuy(wallet, account.address, q)
      setSt({ s: 'confirming', sig })
      setSt({ s: 'done', sig, status: await confirmSignature(sig) })
    } catch (e) {
      setSt({ s: 'error', message: formatError(e) })
    }
  }

  const busy = st.s === 'quoting' || st.s === 'signing' || st.s === 'confirming'
  return (
    <Card className="gap-3 p-4">
      <Text className="text-lg font-bold text-neutral-900 dark:text-white">Own a slice of {asset.name}</Text>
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
        <Text className="text-sm text-neutral-500">
          ${amount} is about {localMoney(amount, fx)} at today's USDC rate.
        </Text>
      ) : null}
      {st.s === 'quoted' || st.s === 'signing' ? (
        <Text className="text-sm text-neutral-600 dark:text-neutral-300">
          {shares(st.q.outAmount) != null
            ? `You get ${shares(st.q.outAmount)!.toFixed(5)} ${issuer.symbol} shares via`
            : 'Route:'}{' '}
          {st.q.routePlan.map((r) => r.swapInfo.label).join(' → ')}, {(Number(st.q.priceImpactPct) * 100).toFixed(2)}%
          price impact.
        </Text>
      ) : null}
      {st.s === 'confirming' ? (
        <Text className="text-sm text-neutral-500">Sent. Waiting for Solana to confirm…</Text>
      ) : null}
      {st.s === 'done' ? (
        <Pressable onPress={() => void Linking.openURL(`https://solscan.io/tx/${st.sig}`)}>
          <Text className="text-sm text-emerald-600">Bought. Swap {st.status} onchain. View on Solscan</Text>
        </Pressable>
      ) : null}
      {st.s === 'error' ? <Text className="text-sm text-rose-500">{st.message}</Text> : null}
      {wallet.account ? (
        <Text selectable className="text-xs text-neutral-500">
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
      <Text className="text-xs text-neutral-500">
        Routed by Jupiter, signed in your wallet through Mobile Wallet Adapter. Mainnet. Tokenized stocks are not
        available to US persons.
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
