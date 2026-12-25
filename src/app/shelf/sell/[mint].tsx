import { useLocalSearchParams } from 'expo-router'

import { SellFeatureSell } from '@/features/sell/sell-feature-sell'

export default function SellScreen() {
  const { mint, id } = useLocalSearchParams<{ mint: string; id?: string }>()
  return <SellFeatureSell id={id ?? null} mint={mint} />
}
