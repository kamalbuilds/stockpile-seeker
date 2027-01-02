import { createMMKV } from 'react-native-mmkv'
import { useQuery } from '@tanstack/react-query'
import { useMobileWallet } from '@wallet-ui/react-native-kit'
import { router } from 'expo-router'
import { Card } from 'heroui-native/card'
import { Pressable, Text, View } from 'react-native'

import { Label } from '@/features/basket/ui/paper'
import { wrapMain, wrapRow, wrapSide } from '@/features/shell/ui/wrap-row'
import { shelfApi } from '@/features/shelf/data-access/shelf-api'
import { tokenBalances } from '@/features/shelf/data-access/wallet-balances'
import { pct, usd } from '@/features/shelf/util/format'
import { sharesFromRaw } from '@/features/shelf/util/shares'
import { heldStocks, loadStockMints } from '@/features/shelf/util/stock-mints'
import { WalletUiConnectButton } from '@/features/wallet/ui/wallet-ui-connect-button'

const stockStore = createMMKV({ id: 'stock-mints' })

export function WalletHoldings() {
  const wallet = useMobileWallet()
  const owner = wallet.account?.address
  const q = useQuery({
    enabled: !!owner,
    queryFn: async () => {
      const bal = await tokenBalances(owner!).catch(() => null)
      // Only stock tokens are named to the service: with no list, none are, and swap history still finds holdings.
      const stocks = await loadStockMints(shelfApi.mints, stockStore)
      const pnl = await shelfApi.wallet(owner!, heldStocks(bal, stocks.mints))
      return { pnl, bal, listFailed: stocks.failed }
    },
    queryKey: ['wallet-pnl', owner],
    refetchInterval: 60_000,
  })

  if (!owner) {
    return (
      <Card className="gap-2 p-4">
        <Label>Your wallet</Label>
        <Text className="text-base text-foreground">
          Connect a wallet to see the tokenized stocks you hold, with profit and loss against your real cost.
        </Text>
        <WalletUiConnectButton connect={wallet.connect}>Connect wallet</WalletUiConnectButton>
      </Card>
    )
  }
  const rows = (q.data?.pnl.holdings ?? []).map((h) => {
    // Chain balances are raw token units: scale once to shares. The wallet API's bought and sold quantities are already shares.
    const rawQty = q.data?.bal ? (q.data.bal[h.mint] ?? 0) : null
    const traded = h.boughtQty != null && h.soldQty != null ? Math.max(0, h.boughtQty - h.soldQty) : null
    const qty = rawQty === null ? traded : sharesFromRaw(rawQty, h.multiplier)
    // An unreadable count still lists the stock: hiding it would look like it is gone.
    const has = rawQty === null ? traded === null || traded > 0 : rawQty > 0
    return {
      h,
      has,
      qty,
      value: qty != null && h.price ? qty * h.price : null,
      cost: qty != null && h.avgBuyUsd != null ? qty * h.avgBuyUsd : null,
    }
  })
  const held = rows.filter((r) => r.has)
  const total = held.every((r) => r.value != null) ? held.reduce((s, r) => s + (r.value ?? 0), 0) : null
  return (
    <Card className="gap-2 p-4">
      <Label>Your wallet</Label>
      <Text selectable className="text-xs text-muted">
        {owner}
      </Text>
      {q.isPending ? <Text className="text-muted">Reading your wallet…</Text> : null}
      {q.isError ? <Text className="text-sm text-danger">Could not read this wallet right now.</Text> : null}
      {q.data?.listFailed ? <Text className="text-sm text-danger">The list of stock tokens could not be loaded, so a stock received by transfer may be missing. It is checked again.</Text> : null}
      {q.data && !q.data.listFailed && held.length === 0 ? (
        <Text className="text-muted">
          No tokenized stocks in this wallet.
        </Text>
      ) : null}
      {held.length > 0 && total != null ? (
        <Text className="text-3xl font-bold text-foreground">{usd(total, total < 1 ? 4 : 2)}</Text>
      ) : null}
      {held.map(({ h, qty, value, cost }) => {
        const gain = value != null && cost != null ? value - cost : null
        return (
          <Pressable
            key={h.mint}
            className="rounded-2xl border border-border bg-surface px-4 py-3"
            onPress={() => router.push({ params: { id: h.assetId }, pathname: '/scan/asset/[id]' })}
            style={wrapRow}
          >
            <View style={wrapMain}>
              <Text className="font-semibold text-foreground">
                {h.company} <Text className="font-normal text-muted">· {h.symbol}</Text>
              </Text>
              <Text className="text-xs text-muted">
                {qty != null ? `${qty.toFixed(6)} shares held` : 'Share count unreadable'} ·{' '}
                {h.avgBuyUsd != null
                  ? `avg cost ${usd(h.avgBuyUsd)}`
                  : h.multiplier == null
                    ? 'cost unreadable'
                    : 'received by transfer, no cost basis'}
              </Text>
            </View>
            <View className="items-end" style={wrapSide}>
              <Pressable
                accessibilityLabel={`Sell ${h.company}`}
                accessibilityRole="button"
                className="min-h-12 justify-center px-2"
                onPress={() => router.push({ params: { id: h.assetId, mint: h.mint }, pathname: '/shelf/sell/[mint]' })}
              >
                <Text className="font-semibold text-foreground underline">Sell</Text>
              </Pressable>
              <Text className="font-semibold text-foreground">
                {usd(value, (value ?? 0) < 1 ? 4 : 2)}
              </Text>
              <Text className={(gain ?? 0) >= 0 ? 'text-xs text-success' : 'text-xs text-danger'}>
                {gain != null
                  ? `${gain >= 0 ? '+' : '-'}${usd(Math.abs(gain), 4)} (${pct(cost != null && cost > 0 ? (gain / cost) * 100 : null)})`
                  : 'cost basis n/a'}
              </Text>
            </View>
          </Pressable>
        )
      })}
      {held.length > 0 && q.data ? (
        <Text className="text-xs text-muted">
          Unrealized {usd(q.data.pnl.unrealizedPnlUsd, 4)} · realized {usd(q.data.pnl.realizedPnlUsd, 4)} on tokenized
          stocks. Only stocks from the Stockpile catalog are counted.
        </Text>
      ) : null}
    </Card>
  )
}
