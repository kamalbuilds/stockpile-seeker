import { useStore } from '@nanostores/react'
import { useQuery } from '@tanstack/react-query'
import { router } from 'expo-router'
import { Linking, View } from 'react-native'

import { InkButton, LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { Label, Leader, Mono, Receipt, Rule, Serif, usePaper } from '@/features/basket/ui/paper'
import { UPDATE_NOTE, UPDATE_TO_BUY, UPDATE_URL } from '@/features/basket/ui/update-words'
import { $config, loadConfig, updateNeeded } from '@/features/shelf/data-access/app-config'
import { APP_VERSION } from '@/features/shelf/util/version'

// True while our service says that this version is too old to buy. Nothing heard is never a yes.
export function useUpdateNeeded(): boolean {
  useQuery({ queryFn: loadConfig, queryKey: ['app-config'], refetchInterval: 5 * 60_000 })
  return updateNeeded(useStore($config))
}

const openUpdate = () => void Linking.openURL(UPDATE_URL)

// Stands where the buttons to buy would be, and only where the country gate allows buying. Selling is never replaced: see UpdateNote.
export function UpdateNeeded() {
  const p = usePaper()
  const { minVersion } = useStore($config)
  return (
    <View style={{ gap: 14 }}>
      <Receipt>
        <Label>Update needed</Label>
        <Serif accessibilityRole="header" style={{ fontSize: 30, fontWeight: '700', lineHeight: 36 }}>{UPDATE_TO_BUY.title}</Serif>
        <Mono style={{ fontSize: 14, lineHeight: 21 }}>{UPDATE_TO_BUY.body}</Mono>
        <Rule />
        <Leader label="On this phone" value={APP_VERSION} tone="warn" />
        {minVersion ? <Leader label="Needed" value={`${minVersion} or newer`} /> : null}
        <Rule dashed={false} />
        <Leader strong label="Your stocks" sub={UPDATE_TO_BUY.holdings} value="in your wallet" />
      </Receipt>
      <InkButton hint="Opens the download page in your browser" label="Get the new version" onPress={openUpdate} />
      <LineButton label="See what you hold" onPress={() => router.navigate('/shelf')} />
      <Mono selectable style={{ color: p.mute, fontSize: 12, lineHeight: 17 }}>{UPDATE_URL.replace('https://', '')}</Mono>
    </View>
  )
}

// The same news without an invitation to buy: shown beside a working sale, and where buying is refused or not checked yet.
export function UpdateNote({ sale }: { sale?: boolean }) {
  return (
    <View style={{ gap: 4 }}>
      <Notice title={UPDATE_NOTE.title} tone="ink">{sale ? UPDATE_NOTE.sale : UPDATE_NOTE.body}</Notice>
      <TextAction label="Get the new version" onPress={openUpdate} />
    </View>
  )
}
