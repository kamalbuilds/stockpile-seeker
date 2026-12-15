import { useQuery } from '@tanstack/react-query'
import { useMobileWallet } from '@wallet-ui/react-native-kit'
import { router } from 'expo-router'
import { Button } from 'heroui-native/button'
import { Card } from 'heroui-native/card'
import { Pressable, Text, View } from 'react-native'

import { shelfApi } from '@/features/shelf/data-access/shelf-api'
import { tokenBalances } from '@/features/shelf/data-access/wallet-balances'
import { pct, usd } from '@/features/shelf/util/format'

export function WalletHoldings() {
  const wallet = useMobileWallet()
  const owner = wallet.account?.address
  const q = useQuery({
    enabled: !!owner,
    queryFn: async () => {
      const bal = await tokenBalances(owner!).catch(() => null)
      const pnl = await shelfApi.wallet(owner!, bal ? Object.keys(bal).filter((m) => bal[m] > 0) : [])
      return { pnl, bal }
    },
    queryKey: ['wallet-pnl', owner],
    refetchInterval: 60_000,
  })

  if (!owner) {
    return (
      <Card className="gap-2 p-4">
        <Text className="text-xs font-semibold uppercase tracking-wider text-neutral-500">Your wallet</Text>
        <Text className="text-base text-neutral-900 dark:text-white">
          Connect a wallet to see the tokenized stocks you hold, with profit and loss against your real cost.
        </Text>
        <Button onPress={() => void wallet.connect()}>Connect wallet</Button>
      </Card>
    )
  }
  const rows = (q.data?.pnl.holdings ?? []).map((h) => {
    const qty = q.data?.bal ? (q.data.bal[h.mint] ?? 0) : Math.max(0, h.boughtQty - h.soldQty)
    return { h, qty, value: h.price ? qty * h.price : null, cost: h.avgBuyUsd == null ? null : qty * h.avgBuyUsd }
  })
  const held = rows.filter((r) => r.qty > 0)
  const total = held.reduce((s, r) => s + (r.value ?? 0), 0)
  return (
    <Card className="gap-2 p-4">
      <Text className="text-xs font-semibold uppercase tracking-wider text-neutral-500">Your wallet</Text>
      <Text selectable className="text-xs text-neutral-500">
        {owner}
      </Text>
      {q.isPending ? <Text className="text-neutral-500">Reading your wallet…</Text> : null}
      {q.isError ? <Text className="text-sm text-rose-500">Could not read this wallet right now.</Text> : null}
      {q.data && held.length === 0 ? (
        <Text className="text-neutral-500">
          No tokenized stocks in this wallet yet. Buy your first slice from any asset page.
        </Text>
      ) : null}
      {held.length > 0 ? (
        <Text className="text-3xl font-bold text-neutral-900 dark:text-white">{usd(total, total < 1 ? 4 : 2)}</Text>
      ) : null}
      {held.map(({ h, qty, value, cost }) => {
        const gain = value != null && cost != null ? value - cost : null
        return (
          <Pressable
            key={h.mint}
            className="flex-row items-center justify-between rounded-2xl bg-neutral-100 px-4 py-3 dark:bg-neutral-900"
            onPress={() => router.push({ params: { id: h.assetId }, pathname: '/asset/[id]' })}
          >
            <View className="flex-1">
              <Text className="font-semibold text-neutral-900 dark:text-white">
                {h.company} <Text className="font-normal text-neutral-500">· {h.symbol}</Text>
              </Text>
              <Text className="text-xs text-neutral-500">
                {qty.toFixed(6)} held · {h.avgBuyUsd == null ? 'received by transfer, no cost basis' : `avg cost ${usd(h.avgBuyUsd)}`}
              </Text>
            </View>
            <View className="items-end">
              <Text className="font-semibold text-neutral-900 dark:text-white">
                {usd(value, (value ?? 0) < 1 ? 4 : 2)}
              </Text>
              <Text className={(gain ?? 0) >= 0 ? 'text-xs text-emerald-600' : 'text-xs text-rose-500'}>
                {gain != null
                  ? `${gain >= 0 ? '+' : '-'}${usd(Math.abs(gain), 4)} (${pct(cost != null && cost > 0 ? (gain / cost) * 100 : null)})`
                  : 'cost basis n/a'}
              </Text>
            </View>
          </Pressable>
        )
      })}
      {held.length > 0 && q.data ? (
        <Text className="text-xs text-neutral-500">
          Unrealized {usd(q.data.pnl.unrealizedPnlUsd, 4)} · realized {usd(q.data.pnl.realizedPnlUsd, 4)} on tokenized
          stocks. Only stocks from the Stockpile catalog are counted.
        </Text>
      ) : null}
    </Card>
  )
}
