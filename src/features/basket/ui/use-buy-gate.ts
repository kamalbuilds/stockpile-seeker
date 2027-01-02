import { useStore } from '@nanostores/react'
import { useQuery } from '@tanstack/react-query'

import { useSpend } from '@/features/basket/data-access/spend-store'
import { buyBlock } from '@/features/basket/util/basket'
import { $answers, gateOf, screenCountry, type Gate } from '@/features/basket/util/buy-gate'
import { askCountry } from '@/features/shelf/util/buy'

// The answer every screen and the reminder read. chosen is for a screen holding a country not yet saved.
export function useBuyGate(chosen?: string | null): Gate {
  const saved = useSpend().country
  const country = screenCountry(saved, chosen)
  const answers = useStore($answers)
  // Never counted as fresh: a yes dropped by a refusal is asked for again as soon as a screen needs it.
  const asked = useQuery({
    queryFn: () => askCountry(country),
    queryKey: ['buy-gate', country],
    refetchInterval: 60_000,
    staleTime: 0,
  })
  // With no country chosen this is never a yes: the reason says to choose one.
  const gate = gateOf(buyBlock(country), answers[country ?? ''])
  return gate.state === 'unknown' ? { again: () => void asked.refetch(), checking: asked.isFetching, state: 'unknown' } : gate
}
