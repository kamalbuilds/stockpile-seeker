import { useQuery } from '@tanstack/react-query'

import { useSpend } from '@/features/basket/data-access/spend-store'
import { buyBlock } from '@/features/basket/util/basket'
import { countryRefusal } from '@/features/shelf/util/buy'

// Why buying is off here, or null: the service's answer for this connection first, then the country chosen on the phone.
// Every screen that would invite a buy asks this, not the phone's setting alone.
export function useBuyRefusal(): string | null {
  const { country } = useSpend()
  const service = useQuery({
    queryFn: () => countryRefusal(country),
    queryKey: ['buy-refusal', country],
    refetchInterval: 5 * 60_000,
    staleTime: 60_000,
  })
  return service.data ?? buyBlock(country)
}
