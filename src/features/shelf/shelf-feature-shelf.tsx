import Ionicons from '@expo/vector-icons/Ionicons'
import { useQuery } from '@tanstack/react-query'
import { router } from 'expo-router'
import { Card } from 'heroui-native/card'
import { Alert, Image, Pressable, Text, View } from 'react-native'

import { InkButton } from '@/features/basket/ui/buttons'
import { Label, Mono, Serif, usePaper } from '@/features/basket/ui/paper'
import { shelfApi } from '@/features/shelf/data-access/shelf-api'
import { removeFromShelf, useShelf } from '@/features/shelf/data-access/shelf-store'
import { pct, timeAgo, usd } from '@/features/shelf/util/format'
import { WalletHoldings } from '@/features/shelf/ui/wallet-holdings'
import { CoinGeckoAttribution } from '@/features/shelf/ui/coingecko-attribution'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'
import { wrapMain, wrapRow, wrapSide } from '@/features/shell/ui/wrap-row'

const STAKE = 5

export function ShelfFeatureShelf() {
  const paper = usePaper()
  const items = useShelf()
  const ids = [...new Set(items.map((i) => i.assetId))]
  const prices = useQuery({
    enabled: ids.length > 0,
    queryFn: () => shelfApi.prices(ids),
    queryKey: ['prices', ids.join(',')],
    refetchInterval: 60_000,
  })
  const now = prices.data?.prices ?? {}

  const priced = items.filter((i) => i.priceAtScan && now[i.assetId])
  const value = priced.reduce((sum, i) => sum + (STAKE * (now[i.assetId] as number)) / (i.priceAtScan as number), 0)
  const cost = priced.length * STAKE

  if (items.length === 0) {
    return (
      <ShellUiPage>
        <WalletHoldings />
        <View className="items-center gap-4 px-6 py-6">
          <Ionicons color={paper.mute} name="file-tray-stacked-outline" size={56} />
          <Serif style={{ fontSize: 24, fontWeight: '700', textAlign: 'center' }}>Your shelf is empty</Serif>
          <Text className="text-center text-muted">
            Scan the things you already buy. Each one lands here next to the company that makes it, priced from the
            moment you scanned.
          </Text>
          <InkButton label="Scan something" onPress={() => router.push('/scan')} />
        </View>
        <CoinGeckoAttribution what="Wallet PnL and prices" />
      </ShellUiPage>
    )
  }

  return (
    <ShellUiPage>
      <WalletHoldings />
      <Card className="gap-1 p-5">
        <Label>
          If you had put {usd(STAKE, 0)} into each thing you scanned
        </Label>
        <Mono style={{ fontSize: 34, fontWeight: '800' }}>{priced.length ? usd(value) : '...'}</Mono>
        <Text className={value >= cost ? 'text-base text-success' : 'text-base text-danger'}>
          {priced.length
            ? `${pct(((value - cost) / cost) * 100)} on ${usd(cost, 0)} across ${priced.length} ${priced.length === 1 ? 'brand' : 'brands'}`
            : 'Pricing your shelf'}
        </Text>
      </Card>

      {items.map((i) => {
        const p = now[i.assetId]
        const change = p && i.priceAtScan ? ((p - i.priceAtScan) / i.priceAtScan) * 100 : null
        return (
          <Pressable
            key={i.key}
            className="rounded-2xl border border-border bg-surface p-3"
            onLongPress={() =>
              Alert.alert('Remove from shelf?', i.product ?? i.company, [
                { text: 'Cancel' },
                { onPress: () => removeFromShelf(i.key), style: 'destructive', text: 'Remove' },
              ])
            }
            onPress={() => router.push({ params: { id: i.assetId }, pathname: '/scan/asset/[id]' })}
            style={wrapRow}
          >
            {i.image ? (
              <Image source={{ uri: i.image }} style={{ width: 44, height: 44, borderRadius: 10 }} />
            ) : (
              <View className="h-11 w-11 items-center justify-center rounded-xl bg-surface-secondary">
                <Text className="font-bold text-muted">{i.symbol.slice(0, 2)}</Text>
              </View>
            )}
            <View style={wrapMain}>
              <Text className="font-semibold text-foreground" numberOfLines={1}>
                {i.product ?? i.company}
              </Text>
              <Text className="text-xs text-muted">
                {i.company} · {i.symbol} · scanned {timeAgo(i.scannedAt)}
              </Text>
            </View>
            <View className="items-end" style={wrapSide}>
              <Text className="font-semibold text-foreground">{usd(p)}</Text>
              <Text className={(change ?? 0) >= 0 ? 'text-xs text-success' : 'text-xs text-danger'}>
                {pct(change)}
              </Text>
            </View>
          </Pressable>
        )
      })}
      <Text className="text-center text-xs text-muted">
        Tap to open, hold to remove. Change is measured from the price when you scanned.
      </Text>
      <CoinGeckoAttribution what="Prices" />
    </ShellUiPage>
  )
}
