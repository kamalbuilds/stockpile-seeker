import { useEffect, useState } from 'react'

import { Notice } from '@/features/basket/ui/buttons'
import { windowWords } from '@/features/basket/ui/approval-words'

// Seconds left to approve in the wallet. The engine goes on waiting after zero, so there is no second go here: the screen changes when the engine answers.
export function WindowNotice({ until, noun }: { until: number; noun: 'purchase' | 'sale' }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const w = windowWords(Math.max(0, Math.ceil((until - now) / 1000)), noun)
  return (
    <Notice title={w.title} tone={w.tone}>
      {w.body}
    </Notice>
  )
}
