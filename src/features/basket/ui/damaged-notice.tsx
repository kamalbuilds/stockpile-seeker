import { Notice } from '@/features/basket/ui/buttons'
import { DAMAGED } from '@/features/basket/util/order'

export function DamagedNotice() {
  return (
    <Notice title="Buying is off" tone="bad">
      {`${DAMAGED} Selling still works.`}
    </Notice>
  )
}
