import { useEffect, useState } from 'react'
import { View } from 'react-native'

import { LineButton, Notice } from '@/features/basket/ui/buttons'

// Seconds left to approve in the wallet. At zero the request was not sent, and the person can start a new one.
export function WindowNotice({ until, noun, onAgain }: { until: number; noun: 'purchase' | 'sale'; onAgain: () => void }) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const left = Math.max(0, Math.ceil((until - now) / 1000))
  if (left > 0)
    return (
      <Notice title={`Approve in your wallet within ${left} seconds`} tone={left > 8 ? 'ink' : 'warn'}>
        {`The ${noun} can only be sent for this long. After that it is not sent and nothing changes in your wallet.`}
      </Notice>
    )
  return (
    <View style={{ gap: 8 }}>
      <Notice title={`The ${noun} was not sent`} tone="warn">
        {`The time to approve ran out, so nothing was ${noun === 'sale' ? 'sold' : 'bought'}. If your wallet still shows the request, close it.`}
      </Notice>
      <LineButton label="Try again" onPress={onAgain} />
    </View>
  )
}
