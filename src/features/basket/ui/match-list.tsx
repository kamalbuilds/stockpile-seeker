import type { Signature } from '@solana/kit'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Alert, Linking, View } from 'react-native'

import { InkButton, LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { movedLine, readMoved, type ReadTx } from '@/features/basket/ui/matches'
import { Mono, usePaper } from '@/features/basket/ui/paper'
import { declineMatches, pickMatch, type OrderLeg, type OrderStore } from '@/features/basket/util/order'
import { USDC, WSOL } from '@/features/basket/util/verify-swap'
import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'

interface Seen {
  line: string | null
  at: number | null
}

// One possible match, read from the chain. Null when the node cannot show it: the person can still open it on Solscan.
async function look(signature: string, owner: string, leg: OrderLeg): Promise<Seen | null> {
  try {
    const tx = await mainnetRpc
      .getTransaction(signature as Signature, { commitment: 'confirmed', encoding: 'json', maxSupportedTransactionVersion: 1 })
      .send({ abortSignal: AbortSignal.timeout(10_000) })
    if (!tx) return null
    const money = leg.side === 'sell' ? USDC : (leg.inMint ?? USDC)
    const lamports = money === WSOL
    const moved = readMoved(tx as unknown as ReadTx, owner, leg.mint, money, lamports)
    return moved ? { at: moved.at, line: movedLine(moved, leg, lamports) } : null
  } catch {
    return null
  }
}

const when = (ms: number) => new Date(ms).toLocaleString([], { day: 'numeric', hour: 'numeric', minute: '2-digit', month: 'short' })

// Wallet transactions that may be this purchase or sale. The person says which one is theirs, or that none is. Nothing is picked for them.
export function Matches({ store, orderId, leg, noun }: { store: OrderStore; orderId: string; leg: OrderLeg; noun: 'purchase' | 'sale' }) {
  const p = usePaper()
  const [error, setError] = useState<string | null>(null)
  const owner = store.all().find((o) => o.id === orderId)?.owner
  const sigs = leg.candidates ?? []
  const seen = useQuery({
    enabled: !!owner && sigs.length > 0,
    queryFn: () => Promise.all(sigs.map((s) => look(s, owner!, leg))),
    queryKey: ['matches', orderId, leg.assetId, ...sigs],
    staleTime: Infinity,
  })

  function act(fn: () => void) {
    setError(null)
    try {
      fn()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'That did not work. Try again.')
    }
  }

  function none() {
    Alert.alert(`Is none of these your ${noun}?`, `They are set aside and never offered again. If one of them is your ${noun} and you set it aside, it could be repeated.`, [
      { style: 'cancel', text: 'Look again' },
      { onPress: () => act(() => declineMatches(store, orderId, leg.assetId)), style: 'destructive', text: 'None of these' },
    ])
  }

  return (
    <View style={{ gap: 10 }}>
      <Notice title={`Is one of these your ${noun}?`} tone="warn">
        {`Your wallet shows ${sigs.length} transaction${sigs.length > 1 ? 's' : ''} that could be this one. Pick yours, or say that none of them is. Nothing is picked for you.`}
      </Notice>
      {sigs.map((sig, i) => {
        const s = seen.data?.[i]
        return (
          <View key={sig} style={{ borderColor: p.mute, borderRadius: 8, borderWidth: 1, gap: 4, padding: 12 }}>
            <Mono style={{ fontSize: 14, fontWeight: '700' }}>{seen.isPending ? 'Reading it from Solana...' : (s?.line ?? 'We could not read what this one did')}</Mono>
            <Mono style={{ color: p.mute, fontSize: 13 }}>{s?.at ? when(s.at) : 'Time unknown'}</Mono>
            <TextAction label="View on Solscan" onPress={() => void Linking.openURL(`https://solscan.io/tx/${sig}`)} />
            <InkButton hint={`Makes this transaction the ${noun} for this stock`} label="This one" onPress={() => act(() => pickMatch(store, orderId, leg.assetId, sig))} />
          </View>
        )
      })}
      {error ? <Notice title="That did not work" tone="bad">{error}</Notice> : null}
      <LineButton label="None of these" onPress={none} />
    </View>
  )
}
