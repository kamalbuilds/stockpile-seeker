import { useQuery } from '@tanstack/react-query'
import { router } from 'expo-router'
import { Image, Pressable, Text, View } from 'react-native'

import { shelfApi } from '@/features/shelf/data-access/shelf-api'
import { compactUsd, pct, usd } from '@/features/shelf/util/format'

export function Discover() {
  const d = useQuery({ queryFn: () => shelfApi.discover(), queryKey: ['discover'], refetchInterval: 120_000 })
  if (!d.data?.assets.length) return null
  return (
    <View className="gap-2">
      <Text className="text-sm font-semibold uppercase tracking-wider text-neutral-500">
        Discover: most traded today
      </Text>
      {d.data.assets.map((a) => (
        <Pressable
          key={a.id}
          className="flex-row items-center gap-3 rounded-2xl bg-neutral-100 px-4 py-3 dark:bg-neutral-900"
          onPress={() => router.push({ params: { id: a.id }, pathname: '/asset/[id]' })}
        >
          {a.image ? <Image source={{ uri: a.image }} style={{ width: 36, height: 36, borderRadius: 18 }} /> : null}
          <View className="flex-1">
            <Text className="font-semibold text-neutral-900 dark:text-white">
              {a.name} <Text className="font-normal text-neutral-500">· {a.symbol}</Text>
            </Text>
            <Text className="text-xs text-neutral-500" numberOfLines={1}>
              {a.brands.join(' · ')} · {compactUsd(a.volumeUsd)} 24h vol
            </Text>
          </View>
          <View className="items-end">
            <Text className="font-semibold text-neutral-900 dark:text-white">{usd(a.price)}</Text>
            <Text className={(a.change24hPct ?? 0) >= 0 ? 'text-xs text-emerald-600' : 'text-xs text-rose-500'}>
              {pct(a.change24hPct)}
            </Text>
          </View>
        </Pressable>
      ))}
    </View>
  )
}
