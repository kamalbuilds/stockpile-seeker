import { useQuery } from '@tanstack/react-query'
import { router } from 'expo-router'
import { Image, Pressable, Text, View } from 'react-native'

import { Label } from '@/features/basket/ui/paper'
import { shelfApi } from '@/features/shelf/data-access/shelf-api'
import { compactUsd, pct, usd } from '@/features/shelf/util/format'
import { wrapMain, wrapRow, wrapSide } from '@/features/shell/ui/wrap-row'

export function Discover() {
  const d = useQuery({ queryFn: () => shelfApi.discover(), queryKey: ['discover'], refetchInterval: 120_000 })
  if (!d.data?.assets.length) return null
  return (
    <View className="gap-2">
      <Label>
        Discover: most traded today
      </Label>
      {d.data.assets.map((a) => (
        <Pressable
          key={a.id}
          className="rounded-2xl border border-border bg-surface px-4 py-3"
          onPress={() => router.push({ params: { id: a.id }, pathname: '/scan/asset/[id]' })}
          style={wrapRow}
        >
          {a.image ? <Image source={{ uri: a.image }} style={{ width: 36, height: 36, borderRadius: 18 }} /> : null}
          <View style={wrapMain}>
            <Text className="font-semibold text-foreground">
              {a.name} <Text className="font-normal text-muted">· {a.symbol}</Text>
            </Text>
            <Text className="text-xs text-muted" numberOfLines={1}>
              {a.brands.join(' · ')} · {compactUsd(a.volumeUsd)} 24h vol
            </Text>
          </View>
          <View className="items-end" style={wrapSide}>
            <Text className="font-semibold text-foreground">{usd(a.price)}</Text>
            <Text className={(a.change24hPct ?? 0) >= 0 ? 'text-xs text-success' : 'text-xs text-danger'}>
              {pct(a.change24hPct)}
            </Text>
          </View>
        </Pressable>
      ))}
    </View>
  )
}
