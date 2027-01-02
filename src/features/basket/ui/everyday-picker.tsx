import { Pressable, View } from 'react-native'

import { addHabit, removeHabit, useSpend } from '@/features/basket/data-access/spend-store'
import { LineButton, Notice } from '@/features/basket/ui/buttons'
import { useCatalog } from '@/features/basket/ui/company-picker'
import { EVERYDAY, suggestedCents } from '@/features/basket/ui/everyday'
import { spendMoney } from '@/features/basket/ui/money'
import { displayName } from '@/features/basket/ui/names'
import { Mono, usePaper } from '@/features/basket/ui/paper'

const HOW_OFTEN = { month: 'a month', week: 'a week' } as const

// The brands most people pay for, each with an amount that one tap accepts. Tap again to take it out.
export function EverydayPicker({ currency }: { currency: string }) {
  const p = usePaper()
  const spend = useSpend()
  const catalog = useCatalog()
  const known = new Map((catalog.data?.companies ?? []).map((c) => [c.id, c]))
  const rows = EVERYDAY.filter((e) => known.has(e.id))
  if (catalog.isError && !catalog.data)
    return (
      <View style={{ gap: 8 }}>
        <Notice title="The brand list could not be loaded" tone="warn">Check your connection. You can also go on and add brands later.</Notice>
        <LineButton busy={catalog.isFetching} label="Try again" onPress={() => void catalog.refetch()} />
      </View>
    )
  if (rows.length === 0) return null
  return (
    <View>
      {rows.map((e) => {
        const company = known.get(e.id)!
        const name = displayName(company.id, company.name)
        const cents = suggestedCents(e.usd, currency)
        const habit = spend.habits.find((h) => h.assetId === e.id)
        const often = HOW_OFTEN[habit ? habit.every : e.every]
        const money = spendMoney(habit ? habit.amountCents : cents, currency)
        return (
          <Pressable
            key={e.id}
            accessibilityHint={habit ? 'Takes it out of your week' : 'Adds it to your week'}
            accessibilityLabel={`${name}, ${money} ${often}`}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: !!habit }}
            onPress={() => (habit ? removeHabit(habit.id) : addHabit({ amountCents: cents, assetId: e.id, every: e.every, image: null, name }))}
            style={{ alignItems: 'center', borderBottomColor: p.rule, borderBottomWidth: 1, borderStyle: 'dashed', flexDirection: 'row', gap: 10, minHeight: 56, paddingVertical: 8 }}
          >
            <View style={{ flex: 1 }}>
              <Mono style={{ fontSize: 16, fontWeight: '700' }}>{name}</Mono>
              <Mono style={{ color: p.mute, fontSize: 13 }}>{`${money} ${often}`}</Mono>
            </View>
            <View style={{ alignItems: 'center', backgroundColor: habit ? p.ink : 'transparent', borderColor: p.ink, borderRadius: 6, borderWidth: 1.5, height: 28, justifyContent: 'center', width: 28 }}>
              {habit ? <Mono style={{ color: p.paper, fontSize: 16, fontWeight: '800' }}>{'\u{2713}'}</Mono> : null}
            </View>
          </Pressable>
        )
      })}
    </View>
  )
}
