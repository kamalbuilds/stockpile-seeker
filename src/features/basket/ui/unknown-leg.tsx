import { useEffect, useState } from 'react'
import { Alert, View } from 'react-native'

import { chain } from '@/features/basket/data-access/basket-orders'
import { InkButton, LineButton, Notice } from '@/features/basket/ui/buttons'
import { Matches } from '@/features/basket/ui/match-list'
import { displayName } from '@/features/basket/ui/names'
import { isIntent, RELEASE_AFTER_MS, resolveUnknown, type OrderLeg, type OrderStore, type Resolution } from '@/features/basket/util/order'

// A wallet-sent signature the chain has not shown for this long is as unknown as a leg with no signature.
const UNSEEN_MS = 2 * 60_000

const since = (l: OrderLeg) => l.startedAt ?? l.updatedAt

export const isUnknown = (l: OrderLeg, now = Date.now()) =>
  isIntent(l) || !!l.candidates?.length || (!!l.walletSent && l.status === 'sent' && !!l.signature && now - since(l) > UNSEEN_MS)

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

// A purchase or sale the wallet may or may not have sent. It holds its company until the chain says, or until the person has looked in their wallet and says nothing is there.
// Releasing is never automatic and is offered only after a clean check of the network. A failed check never offers it.
export function UnknownLeg({ store, orderId, leg, noun }: { store: OrderStore; orderId: string; leg: OrderLeg; noun: 'purchase' | 'sale' }) {
  const [busy, setBusy] = useState(false)
  const [outcome, setOutcome] = useState<Resolution | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const releaseAt = since(leg) + RELEASE_AFTER_MS
  const early = now < releaseAt
  const name = displayName(leg.assetId, leg.name)

  useEffect(() => {
    if (!early) return
    const t = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(t)
  }, [early])

  async function check(confirmed: boolean) {
    setBusy(true)
    setError(null)
    try {
      setOutcome(await resolveUnknown(store, chain, orderId, leg.assetId, confirmed))
    } catch (e) {
      setOutcome(null)
      setError(e instanceof Error ? e.message : 'Could not check the network. Try again.')
    } finally {
      setNow(Date.now())
      setBusy(false)
    }
  }

  function release() {
    Alert.alert(`Is the ${noun} of ${name} missing from your wallet?`, `Open your wallet and look at its recent activity first. If the ${noun} is there and you release this, it could happen twice.`, [
      { style: 'cancel', text: 'Look again' },
      { onPress: () => void check(true), style: 'destructive', text: 'Nothing is there' },
    ])
  }

  const found: Partial<Record<Resolution, { title: string; body: string }>> = {
    adopted: { title: 'Found it', body: `The ${noun} of ${name} is in your wallet history and is being confirmed.` },
    ambiguous: { title: 'More than one match', body: `More than one ${noun} in your wallet could be this one, so it cannot be matched on its own. Open your wallet's recent activity to see which one it is.` },
    released: { title: 'Released', body: `Nothing was ${noun === 'sale' ? 'sold' : 'bought'} for ${name}. You can try again.` },
    waiting: { title: 'Nothing found yet', body: `Your wallet history shows no ${noun} of ${name} so far. You can release it after ${clock(releaseAt)}.` },
    'needs-confirmation': { title: 'Look in your wallet', body: `Your wallet history shows no ${noun} of ${name}. Open your wallet, look at its recent activity, and confirm that none is there.` },
  }
  const result = outcome ? found[outcome] : null

  return (
    <View style={{ gap: 8 }}>
      <Notice title={`We could not confirm this ${noun}`} tone="warn">
        {`${name}: your wallet may or may not have sent it. Check your wallet's recent activity before you try again. It stays locked so it is not repeated by mistake. ${early ? `If nothing is found it can be released after ${clock(releaseAt)}.` : 'If nothing is found, it can be released now.'}`}
      </Notice>
      {leg.candidates?.length ? <Matches leg={leg} noun={noun} orderId={orderId} store={store} /> : null}
      {error ? <Notice title="Could not check the network" tone="bad">{`${error} Nothing can be released until a check works.`}</Notice> : null}
      {result ? <Notice title={result.title} tone={outcome === 'adopted' || outcome === 'released' ? 'good' : 'ink'}>{result.body}</Notice> : null}
      <InkButton busy={busy} hint={`Looks for this ${noun} in your wallet history`} label="Check again" onPress={() => void check(false)} />
      {outcome === 'needs-confirmation' && !error ? <LineButton danger disabled={busy} label={`No ${noun} of ${name} is in my wallet`} onPress={release} /> : null}
    </View>
  )
}
