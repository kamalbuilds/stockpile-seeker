import { useStore } from '@nanostores/react'
import { useEffect, useState } from 'react'
import { View } from 'react-native'

import { Mono, usePaper } from '@/features/basket/ui/paper'
import { checkLine } from '@/features/basket/ui/check-words'
import type { LegProgress } from '@/features/basket/util/buy-basket'
import { $jupiterWait } from '@/features/basket/util/jupiter'

// Shown while prices are checked: a wait is named with its seconds, so a slow basket never looks stuck.
export function CheckProgress({ at }: { at: LegProgress | null }) {
  const p = usePaper()
  const until = useStore($jupiterWait)
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (until === null) return
    const t = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(t)
  }, [until])
  const line = checkLine(at, until === null ? null : Math.max(1, Math.ceil((until - now) / 1000)))
  if (!line) return null
  return (
    <View accessibilityLiveRegion="polite">
      <Mono style={{ color: p.mute, fontSize: 13, lineHeight: 19 }}>{line}</Mono>
    </View>
  )
}
