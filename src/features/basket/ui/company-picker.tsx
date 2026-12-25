import { useQuery } from '@tanstack/react-query'
import { Button } from 'heroui-native/button'
import { useMemo } from 'react'
import { ActivityIndicator, Pressable, TextInput, View } from 'react-native'

import { useDraft } from '@/features/basket/ui/draft'
import { everydayFirst } from '@/features/basket/ui/everyday'
import { displayName } from '@/features/basket/ui/names'
import { Mono, MONO, usePaper } from '@/features/basket/ui/paper'
import { shelfApi, type Company } from '@/features/shelf/data-access/shelf-api'
import { formatError } from '@/features/wallet/util/format-error'

export function useCatalog() {
  return useQuery({ queryFn: () => shelfApi.catalog(), queryKey: ['catalog'], staleTime: 3_600_000 })
}

// Brands people pay for, searchable by company or by any brand it sells ("iphone" finds Apple).
export function CompanyPicker({ chosen, onPick }: { chosen: string[]; onPick: (c: Company) => void }) {
  const p = usePaper()
  const catalog = useCatalog()
  const [q, setQ] = useDraft('brand-search')
  const rows = useMemo(() => {
    const all = everydayFirst(catalog.data?.companies ?? [])
    const needle = q.trim().toLowerCase()
    const hit = needle
      ? all.filter((c) => c.name.toLowerCase().includes(needle) || displayName(c.id, c.name).toLowerCase().includes(needle) || c.brands.some((b) => b.toLowerCase().includes(needle)))
      : all
    return hit.slice(0, 30)
  }, [catalog.data, q])

  if (catalog.isPending) return <ActivityIndicator accessibilityLabel="Loading brands" />
  if (catalog.isError && !catalog.data) {
    return (
      <View style={{ gap: 10 }}>
        <Mono style={{ color: p.bad, fontSize: 14 }}>{formatError(catalog.error)}</Mono>
        <Button variant="outline" onPress={() => void catalog.refetch()}>
          Try again
        </Button>
      </View>
    )
  }
  return (
    <View style={{ gap: 10 }}>
      <TextInput
        accessibilityLabel="Search brands"
        autoCapitalize="none"
        autoCorrect={false}
        onChangeText={setQ}
        placeholder="Type a brand"
        placeholderTextColor={p.mute}
        style={{ borderColor: p.rule, borderRadius: 10, borderWidth: 1, color: p.ink, fontFamily: MONO, fontSize: 16, minHeight: 48, paddingHorizontal: 12 }}
        value={q}
      />
      {rows.length === 0 ? <Mono style={{ color: p.mute, fontSize: 14 }}>No brand matches &quot;{q.trim()}&quot;.</Mono> : null}
      {rows.map((c) => {
        const on = chosen.includes(c.id)
        return (
          <Pressable
            key={c.id}
            accessibilityHint={on ? 'Already in your list' : 'Adds this company to what you spend on'}
            accessibilityLabel={`${displayName(c.id, c.name)}${c.onSolana ? '' : ', counts toward the index'}`}
            accessibilityRole="button"
            accessibilityState={{ disabled: on }}
            disabled={on}
            onPress={() => {
              setQ('')
              onPick(c)
            }}
            style={{ alignItems: 'center', borderBottomColor: p.rule, borderBottomWidth: 1, borderStyle: 'dashed', flexDirection: 'row', gap: 10, minHeight: 52, opacity: on ? 0.45 : 1, paddingVertical: 8 }}
          >
            <View style={{ flex: 1 }}>
              <Mono style={{ fontSize: 15, fontWeight: '700' }}>{displayName(c.id, c.name)}</Mono>
              <Mono numberOfLines={1} style={{ color: p.mute, fontSize: 12 }}>
                {c.brands.slice(0, 5).join(' / ')}
              </Mono>
            </View>
            <Mono style={{ color: c.onSolana ? p.good : p.mute, fontSize: 12 }}>
              {on ? 'ADDED' : c.onSolana ? c.symbol.toUpperCase() : 'INDEX'}
            </Mono>
          </Pressable>
        )
      })}
    </View>
  )
}
