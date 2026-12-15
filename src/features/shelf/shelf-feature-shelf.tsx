import Ionicons from '@expo/vector-icons/Ionicons'
import { useQuery } from '@tanstack/react-query'
import { router } from 'expo-router'
import { Button } from 'heroui-native/button'
import { Card } from 'heroui-native/card'
import { Alert, Image, Pressable, Text, View } from 'react-native'

import { shelfApi } from '@/features/shelf/data-access/shelf-api'
import { removeFromShelf, useShelf } from '@/features/shelf/data-access/shelf-store'
import { pct, timeAgo, usd } from '@/features/shelf/util/format'
import { WalletHoldings } from '@/features/shelf/ui/wallet-holdings'
import { CoinGeckoAttribution } from '@/features/shelf/ui/coingecko-attribution'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'

const STAKE = 5

export function ShelfFeatureShelf() {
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
          <Ionicons color="#9CA3AF" name="file-tray-stacked-outline" size={56} />
          <Text className="text-center text-xl font-bold text-neutral-900 dark:text-white">Your shelf is empty</Text>
          <Text className="text-center text-neutral-500">
            Scan the things you already buy. Each one lands here next to the company that makes it, priced from the
            moment you scanned.
          </Text>
          <Button onPress={() => router.push('/')}>Scan something</Button>
        </View>
        <CoinGeckoAttribution what="Wallet PnL and prices" />
      </ShellUiPage>
    )
  }

  return (
    <ShellUiPage>
      <WalletHoldings />
      <Card className="gap-1 p-5">
        <Text className="text-xs font-semibold uppercase tracking-wider text-neutral-500">
          If you had put {usd(STAKE, 0)} into each thing you scanned
        </Text>
        <Text className="text-4xl font-bold text-neutral-900 dark:text-white">{priced.length ? usd(value) : '…'}</Text>
        <Text className={value >= cost ? 'text-base text-emerald-600' : 'text-base text-rose-500'}>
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
            className="flex-row items-center gap-3 rounded-2xl bg-neutral-100 p-3 dark:bg-neutral-900"
            onLongPress={() =>
              Alert.alert('Remove from shelf?', i.product ?? i.company, [
                { text: 'Cancel' },
                { onPress: () => removeFromShelf(i.key), style: 'destructive', text: 'Remove' },
              ])
            }
            onPress={() => router.push({ params: { id: i.assetId }, pathname: '/asset/[id]' })}
          >
            {i.image ? (
              <Image source={{ uri: i.image }} style={{ width: 44, height: 44, borderRadius: 10 }} />
            ) : (
              <View className="h-11 w-11 items-center justify-center rounded-xl bg-neutral-200 dark:bg-neutral-800">
                <Text className="font-bold text-neutral-500">{i.symbol.slice(0, 2)}</Text>
              </View>
            )}
            <View className="flex-1">
              <Text className="font-semibold text-neutral-900 dark:text-white" numberOfLines={1}>
                {i.product ?? i.company}
              </Text>
              <Text className="text-xs text-neutral-500">
                {i.company} · {i.symbol} · scanned {timeAgo(i.scannedAt)}
              </Text>
            </View>
            <View className="items-end">
              <Text className="font-semibold text-neutral-900 dark:text-white">{usd(p)}</Text>
              <Text className={(change ?? 0) >= 0 ? 'text-xs text-emerald-600' : 'text-xs text-rose-500'}>
                {pct(change)}
              </Text>
            </View>
          </Pressable>
        )
      })}
      <Text className="text-center text-xs text-neutral-500">
        Tap to open, hold to remove. Change is measured from the price when you scanned.
      </Text>
      <CoinGeckoAttribution what="Prices" />
    </ShellUiPage>
  )
}
