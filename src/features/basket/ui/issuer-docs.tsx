import { Linking, View } from 'react-native'

import { TextAction } from '@/features/basket/ui/buttons'
import { Mono, usePaper } from '@/features/basket/ui/paper'
import { issuerDocs } from '@/features/basket/util/issuer-docs'

// Shown on every review before the buy button: a buyer is taken to have read the issuer's documents.
export function IssuerDocs({ issuers }: { issuers: readonly (string | null | undefined)[] }) {
  const p = usePaper()
  const docs = issuerDocs(issuers)
  if (!docs.length) return null
  return (
    <View style={{ gap: 4 }}>
      <Mono style={{ color: p.mute, fontSize: 12, lineHeight: 17 }}>The issuer treats a buyer as having read its prospectus and risk warnings. Read them before you approve.</Mono>
      {docs.map((d) => (
        <TextAction key={d.url} label={d.label} onPress={() => void Linking.openURL(d.url)} />
      ))}
    </View>
  )
}
