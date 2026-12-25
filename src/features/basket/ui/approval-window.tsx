import { useEffect, useState } from 'react'
import { AppState } from 'react-native'

import { Notice } from '@/features/basket/ui/buttons'
import { windowWords } from '@/features/basket/ui/approval-words'

// The time to approve in the wallet, in words that stay true while the wallet covers the app. It is picked again from the clock every second and the moment the app is back on screen. The engine goes on waiting after zero, so there is no second go here: the screen changes when the engine answers.
export function WindowNotice({ until, noun }: { until?: number | null; noun: 'purchase' | 'sale' }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    const s = AppState.addEventListener('change', (state) => state === 'active' && setNow(Date.now()))
    return () => {
      clearInterval(t)
      s.remove()
    }
  }, [])
  const w = windowWords(until ? Math.max(0, Math.ceil((until - now) / 1000)) : null, noun)
  return (
    <Notice title={w.title} tone={w.tone}>
      {w.body}
    </Notice>
  )
}
