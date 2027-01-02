import { buyWords, stockVerdict } from '@/features/basket/util/buy-gate'
import { useBuyGate } from '@/features/basket/ui/use-buy-gate'
import Ionicons from '@expo/vector-icons/Ionicons'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { Button } from 'heroui-native/button'
import { Card } from 'heroui-native/card'
import { Chip } from 'heroui-native/chip'
import { ActivityIndicator, Image, Text, useWindowDimensions, View } from 'react-native'

import { setCountry, useSpend } from '@/features/basket/data-access/spend-store'
import { CountryCheck } from '@/features/basket/ui/country-check'
import { CountryPicker } from '@/features/basket/ui/country-picker'
import { shelfApi, type Asset, type Issuer } from '@/features/shelf/data-access/shelf-api'
import { addToShelf, useShelf } from '@/features/shelf/data-access/shelf-store'
import { closeLabel, compactUsd, pct, usd } from '@/features/shelf/util/format'
import { sharePremium, sharePrice } from '@/features/shelf/util/shares'
import { wrapMain, wrapRow, wrapSide } from '@/features/shell/ui/wrap-row'
import { inOrder, steady, type Steady } from '@/features/shelf/util/steady-best'
import { BuyPanel } from '@/features/shelf/ui/buy-panel'
import { CoinGeckoAttribution } from '@/features/shelf/ui/coingecko-attribution'
import { ExchangeCompare, Holders, LiveTape, SmartMoney, SolanaChart, TokenFacts } from '@/features/shelf/ui/insights'
import { Sparkline } from '@/features/shelf/ui/sparkline'
import { deviceCurrency, localMoney } from '@/features/shelf/util/currency'
import { Label, Mono, Serif, usePaper } from '@/features/basket/ui/paper'
import { displayName } from '@/features/basket/ui/names'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'
import { formatError } from '@/features/wallet/util/format-error'

export function ShelfFeatureAsset({ id }: { id: string }) {
  const { country } = useSpend()
  const asset = useQuery({ queryFn: () => shelfApi.asset(id, country), queryKey: ['asset', id, country], refetchInterval: 30_000 })
  const { width } = useWindowDimensions()
  const p = usePaper()
  const cur = deviceCurrency()
  // One issuer for the whole page: the server's best flips on a refresh, the page only follows it when it matters (see steady).
  const [held, setHeld] = useState<Steady | null>(null)
  const next = asset.data ? steady(held, asset.data) : null
  if (next && next !== held) setHeld(next)
  const a = useMemo(
    () => (asset.data && next ? { ...asset.data, best: next.best, issuers: inOrder(next, asset.data.issuers) } : undefined),
    [asset.data, next],
  )
  const target = a ? (a.issuers.find((i) => i.mint === a.best) ?? a.issuers.find((i) => sharePrice(i) && i.pool) ?? null) : null
  const insights = useQuery({
    enabled: !!target,
    queryFn: () => shelfApi.insights(id, target!.mint, target!.pool, cur),
    queryKey: ['insights', id, target?.mint, cur],
    refetchInterval: 30_000,
  })
  const fx = insights.data?.fx.ok ? insights.data.fx.data : null

  // A refresh that fails keeps the data it had: the error page is only for a page that never loaded, so a purchase on screen is never taken away.
  if (!a) {
    if (asset.isPending)
      return (
        <ShellUiPage centered>
          <ActivityIndicator />
        </ShellUiPage>
      )
    return (
      <ShellUiPage centered>
        <Text className="text-center text-muted">{formatError(asset.error)}</Text>
        <Button variant="outline" onPress={() => void asset.refetch()}>
          Retry
        </Button>
      </ShellUiPage>
    )
  }
  const best = a.issuers.find((i) => i.mint === a.best) ?? null
  const up = (a.reference.change24hPct ?? 0) >= 0
  const upWeek = (a.reference.change7dPct ?? 0) >= 0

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
        <Text className="text-base text-muted">
          <Text className={up ? 'text-success' : 'text-danger'}>{pct(a.reference.change24hPct)} today</Text> ·{' '}
          <Text className={upWeek ? 'text-success' : 'text-danger'}>{pct(a.reference.change7dPct)} 7d</Text>
        </Text>
      </View>
      <Sparkline color={up ? p.good : p.bad} height={72} markAt={a.close?.at} points={a.chart} width={width - 32} />

      <SessionStrip asset={a} best={best} />
      <Verdict asset={{ ...a, serverBest: asset.data?.best ?? null }} best={best} />
      {target ? <SolanaChart insights={insights.data} issuer={target} width={width - 32} /> : null}
      {target ? <ExchangeCompare insights={insights.data} issuer={target} /> : null}
      {target ? <LiveTape insights={insights.data} symbol={target.symbol} /> : null}
      {target ? <Holders insights={insights.data} symbol={target.symbol} /> : null}
      {target ? <SmartMoney insights={insights.data} symbol={target.symbol} /> : null}

      <View className="gap-2">
        <Label>Every {a.symbol} on Solana</Label>
        {a.issuers.map((i) => (
          <IssuerRow key={i.mint} isBest={i.mint === a.best} issuer={i} minLiquidity={a.minLiquidityUsd} />
        ))}
      </View>

      <BuyPanel asset={a} fx={fx} issuer={best} />
      {target ? <TokenFacts insights={insights.data} symbol={target.symbol} /> : null}
      <ShelfButton asset={a} />
      <CoinGeckoAttribution />
    </ShellUiPage>
  )
}

function SessionStrip({ asset, best }: { asset: Asset; best: Issuer | null }) {
  const words = buyWords(useBuyGate())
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
          {usd(asset.close.price)}).{words.closedStrip(!!best)}
        </Text>
      ) : null}
    </Card>
  )
}

function Verdict({ asset, best }: { asset: Asset & { serverBest: string | null }; best: Issuer | null }) {
  const gate = useBuyGate()
  const words = buyWords(gate)
  const { country } = useSpend()
  const verdict = stockVerdict(gate, country, !!best || asset.issuers.some((i) => i.routable))
  const skipped = asset.issuers.filter((i) => i.mint !== asset.best && sharePrice(i))
  const priciest = skipped.reduce<Issuer | null>(
    (m, i) => ((sharePremium(i) ?? -1e9) > (m ? (sharePremium(m) ?? -1e9) : -1e9) ? i : m),
    null,
  )
  return (
    <Card className="gap-2 border border-success/40 p-4">
      <Label>{best ? words.assetLabel(best.mint === asset.serverBest) : 'On Solana'}</Label>
      {verdict === 'pick' ? (
        <View style={{ gap: 8 }}>
          <Text className="text-base text-foreground">Where do you live? Buying is not offered in every country.</Text>
          <CountryPicker onPick={setCountry} value={country} />
        </View>
      ) : verdict === 'reason' && gate.state === 'refused' ? (
        <Text className="text-base text-foreground">{gate.reason}</Text>
      ) : verdict === 'check' && gate.state === 'unknown' ? (
        <CountryCheck gate={gate} />
      ) : best ? (
        <Text className="text-base text-foreground">
          <Text className="font-bold">{best.symbol}</Text> from {best.issuer}:{' '}
          {sharePrice(best) != null ? `${usd(sharePrice(best))} a share, ` : ''}
          {sharePremium(best) != null ? `${pct(sharePremium(best))} vs the all-issuer price, ` : ''}
          {compactUsd(best.liquidityUsd)} in pools
          {best.priceImpactPct != null ? `, ${best.priceImpactPct.toFixed(2)}% impact on $5` : ''}.
        </Text>
      ) : asset.buyRefusal === 'unknown' ? (
        <Text className="text-base text-foreground">Your country could not be read, so nothing is offered for buying.</Text>
      ) : asset.issuers.some((i) => i.routable && i.buy === false) ? (
        <Text className="text-base text-foreground">
          Stockpile does not offer {asset.name} for buying where you are. Prices stay visible, and you can still sell what you hold.
        </Text>
      ) : (
        <Text className="text-base text-foreground">
          No Solana version of {asset.name} has {compactUsd(asset.minLiquidityUsd)} of liquidity and a live Jupiter
          route right now.
        </Text>
      )}
      {priciest && (sharePremium(priciest) ?? 0) > 0.5 ? (
        <Text className="text-sm text-muted">
          {priciest.issuer} is {pct(sharePremium(priciest))} above the all-issuer price with{' '}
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
      ? 'Price per share unreadable'
      : 'No onchain price'
    : i.liquidityUsd < minLiquidity
      ? 'Too thin'
      : i.routable
        ? 'Jupiter route'
        : 'No route'
  return (
    <View className={`rounded-2xl px-4 py-3 ${isBest ? 'bg-success/10' : 'border border-border bg-surface'}`} style={wrapRow}>
      <View style={wrapMain}>
        <Text className="font-semibold text-foreground">
          {i.symbol} <Text className="font-normal text-muted">· {i.issuer}</Text>
        </Text>
        <Text className="text-xs text-muted">
          {compactUsd(i.liquidityUsd)} liquidity · {compactUsd(i.volume24hUsd)} 24h vol · {status}
        </Text>
      </View>
      <View className="items-end" style={wrapSide}>
        <Text className="font-semibold text-foreground">{usd(price)}</Text>
        {premium != null ? (
          <Text className={premium > 0.5 ? 'text-xs text-danger' : 'text-xs text-muted'}>{pct(premium)}</Text>
        ) : null}
      </View>
    </View>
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
