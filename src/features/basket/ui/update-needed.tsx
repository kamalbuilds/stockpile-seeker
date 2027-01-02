import { useStore } from '@nanostores/react'
import { useQuery } from '@tanstack/react-query'
import { router } from 'expo-router'
import { Linking, View } from 'react-native'

import { InkButton, LineButton } from '@/features/basket/ui/buttons'
import { Label, Leader, Mono, Receipt, Rule, Serif, usePaper } from '@/features/basket/ui/paper'
import { UPDATE_URL, updateWords } from '@/features/basket/ui/update-words'
import { $config, loadConfig, updateNeeded } from '@/features/shelf/data-access/app-config'
import { APP_VERSION } from '@/features/shelf/util/version'

// True once our service has said that this version is too old to trade. Nothing heard is never a yes.
export function useUpdateNeeded(): boolean {
  useQuery({ queryFn: loadConfig, queryKey: ['app-config'], refetchInterval: 5 * 60_000 })
  return updateNeeded(useStore($config))
}

// Stands where the buttons to buy or sell would be. Everything the person holds stays on the shelf, one tap away.
export function UpdateNeeded({ place }: { place: 'basket' | 'stock' | 'sale' }) {
  const p = usePaper()
  const { minVersion } = useStore($config)
  const words = updateWords(place)
  return (
    <View style={{ gap: 14 }}>
      <Receipt>
        <Label>Update needed</Label>
        <Serif accessibilityRole="header" style={{ fontSize: 30, fontWeight: '700', lineHeight: 36 }}>{words.title}</Serif>
        <Mono style={{ fontSize: 14, lineHeight: 21 }}>{words.body}</Mono>
        <Rule />
        <Leader label="On this phone" value={APP_VERSION} tone="warn" />
        {minVersion ? <Leader label="Needed" value={`${minVersion} or newer`} /> : null}
        <Rule dashed={false} />
        <Leader strong label="Your stocks" sub={words.holdings} value="in your wallet" />
      </Receipt>
      <InkButton hint="Opens the download page in your browser" label={words.action} onPress={() => void Linking.openURL(UPDATE_URL)} />
      {place === 'sale' ? null : <LineButton label="See what you hold" onPress={() => router.navigate('/shelf')} />}
      <Mono selectable style={{ color: p.mute, fontSize: 12, lineHeight: 17 }}>{UPDATE_URL.replace('https://', '')}</Mono>
    </View>
  )
}
