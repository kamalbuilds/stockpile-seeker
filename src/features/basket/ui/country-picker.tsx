import { getLocales } from 'expo-localization'
import { useMemo, useState } from 'react'
import { Pressable, TextInput, View } from 'react-native'

import { Mono, MONO, usePaper } from '@/features/basket/ui/paper'

const CODES =
  'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' ')

export function countryName(code: string) {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' }).of(code) ?? code
  } catch {
    return code
  }
}

// The user states where they live. The phone's region is offered as a suggestion, never assumed.
export function CountryPicker({ value, onPick }: { value: string | null; onPick: (code: string) => void }) {
  const p = usePaper()
  const [q, setQ] = useState('')
  const guess = getLocales()[0]?.regionCode ?? null
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase()
    if (!needle) return []
    return CODES.map((c) => ({ c, n: countryName(c) }))
      .filter((r) => r.n.toLowerCase().includes(needle) || r.c.toLowerCase() === needle)
      .slice(0, 6)
  }, [q])
  const row = (c: string, lead?: string) => (
    <Pressable
      key={c}
      accessibilityLabel={`${lead ?? ''}${countryName(c)}`}
      accessibilityRole="button"
      accessibilityState={{ selected: value === c }}
      onPress={() => onPick(c)}
      style={{ alignItems: 'center', backgroundColor: value === c ? p.ink : 'transparent', borderColor: p.ink, borderRadius: 10, borderWidth: 1.5, minHeight: 48, justifyContent: 'center', paddingHorizontal: 14 }}
    >
      <Mono style={{ color: value === c ? p.paper : p.ink, fontSize: 15, fontWeight: '700' }}>
        {lead}
        {countryName(c)}
      </Mono>
    </Pressable>
  )
  return (
    <View style={{ gap: 8 }}>
      {guess && CODES.includes(guess) ? row(guess, 'I live in ') : null}
      <TextInput
        accessibilityLabel="Search countries"
        autoCapitalize="none"
        autoCorrect={false}
        onChangeText={setQ}
        placeholder="Somewhere else? Type your country"
        placeholderTextColor={p.mute}
        style={{ borderColor: p.rule, borderRadius: 10, borderWidth: 1, color: p.ink, fontFamily: MONO, fontSize: 16, minHeight: 48, paddingHorizontal: 12 }}
        value={q}
      />
      {rows.map((r) => row(r.c))}
    </View>
  )
}
