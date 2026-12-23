import { getLocales } from 'expo-localization'
import { useMemo } from 'react'
import { Pressable, TextInput, View } from 'react-native'

import { COUNTRY_CODES, countryName, searchCountries } from '@/features/basket/ui/countries'
import { useDraft } from '@/features/basket/ui/draft'
import { Mono, MONO, usePaper } from '@/features/basket/ui/paper'

// The phone's region, when it names a real country.
export function deviceCountry(): string | null {
  const code = getLocales()[0]?.regionCode?.toUpperCase() ?? null
  return code && COUNTRY_CODES.includes(code) ? code : null
}

// The person states where they live. Search finds any country by its name.
export function CountryPicker({ value, onPick }: { value: string | null; onPick: (code: string) => void }) {
  const p = usePaper()
  const [q, setQ] = useDraft('country-search')
  const rows = useMemo(() => searchCountries(q), [q])
  const row = (c: string) => (
    <Pressable
      key={c}
      accessibilityLabel={countryName(c)}
      accessibilityRole="button"
      accessibilityState={{ selected: value === c }}
      onPress={() => {
        setQ('')
        onPick(c)
      }}
      style={{ alignItems: 'center', backgroundColor: value === c ? p.ink : 'transparent', borderColor: p.ink, borderRadius: 10, borderWidth: 1.5, minHeight: 48, justifyContent: 'center', paddingHorizontal: 14 }}
    >
      <Mono style={{ color: value === c ? p.paper : p.ink, fontSize: 15, fontWeight: '700' }}>{countryName(c)}</Mono>
    </Pressable>
  )
  return (
    <View style={{ gap: 8 }}>
      <TextInput
        accessibilityLabel="Search countries"
        autoCapitalize="none"
        autoCorrect={false}
        onChangeText={setQ}
        placeholder="Type your country"
        placeholderTextColor={p.mute}
        style={{ borderColor: p.rule, borderRadius: 10, borderWidth: 1, color: p.ink, fontFamily: MONO, fontSize: 16, minHeight: 48, paddingHorizontal: 12 }}
        value={q}
      />
      {q.trim() && rows.length === 0 ? <Mono style={{ color: p.mute, fontSize: 14 }}>{`No country matches "${q.trim()}".`}</Mono> : null}
      {rows.map((r) => row(r.code))}
    </View>
  )
}
