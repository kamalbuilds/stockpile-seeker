import { Linking, View } from 'react-native'

import { TextAction } from '@/features/basket/ui/buttons'
import { Mono, usePaper } from '@/features/basket/ui/paper'
import { issuerDocs } from '@/features/basket/util/issuer-docs'

// Shown on every review before the buy button.
export function IssuerDocs({ issuers }: { issuers: readonly (string | null | undefined)[] }) {
  const p = usePaper()
  const docs = issuerDocs(issuers)
  if (!docs.length) return null
  return (
    <View style={{ gap: 4 }}>
      {docs.map((d) => (
        <View key={d.url} style={{ gap: 4 }}>
          {d.says ? <Mono style={{ color: p.mute, fontSize: 12, lineHeight: 17 }}>{d.says}</Mono> : null}
          <TextAction label={d.label} onPress={() => void Linking.openURL(d.url)} />
        </View>
      ))}
    </View>
  )
}
