import { useLocalSearchParams } from 'expo-router'

import { ShelfFeatureAsset } from '@/features/shelf/shelf-feature-asset'

export default function AssetScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  return <ShelfFeatureAsset id={id} />
}
