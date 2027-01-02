import { useStore } from '@nanostores/react'
import { useQuery } from '@tanstack/react-query'

import { useSpend } from '@/features/basket/data-access/spend-store'
import { buyBlock } from '@/features/basket/util/basket'
import { $answers, gateOf, type Gate } from '@/features/basket/util/buy-gate'
import { askCountry } from '@/features/shelf/util/buy'

// The answer every screen and the reminder read. chosen is for a screen holding a country not yet saved.
export function useBuyGate(chosen?: string | null): Gate {
  const saved = useSpend().country
  const country = chosen === undefined ? saved : chosen
  const answers = useStore($answers)
  useQuery({
    queryFn: () => askCountry(country),
    queryKey: ['buy-gate', country],
    refetchInterval: 60_000,
    staleTime: 30_000,
  })
  return gateOf(country ? buyBlock(country) : null, answers[country ?? ''])
}
