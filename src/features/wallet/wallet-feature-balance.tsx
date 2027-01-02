import { buyWords } from '@/features/basket/util/buy-gate'
import { useBuyGate } from '@/features/basket/ui/use-buy-gate'
import type { Lamports } from '@solana/kit'
import { Account } from '@wallet-ui/react-native-kit'

import { Notice, TextAction } from '@/features/basket/ui/buttons'
import { Label, Leader, Mono, Receipt, usePaper } from '@/features/basket/ui/paper'
import { useGetBalance } from '@/features/wallet/data-access/use-get-balance'
import { formatError } from './util/format-error'

export const LAMPORTS_PER_SOL = 1_000_000_000n
function formatLamports(lamports: Lamports) {
  const fractional = lamports % LAMPORTS_PER_SOL
  const whole = lamports / LAMPORTS_PER_SOL

  if (fractional === 0n) {
    return `${whole.toLocaleString()} SOL`
  }

  const fractionalDisplay = fractional.toString().padStart(9, '0').replace(/0+$/, '')
  return `${whole.toLocaleString()}.${fractionalDisplay} SOL`
}

export function WalletFeatureBalance({ account }: { account: Account }) {
  const balance = useGetBalance(account.address)
  const p = usePaper()
  const words = buyWords(useBuyGate())
  const value = balance.data?.value
  const balanceText = value !== undefined ? formatLamports(value) : balance.isError ? 'Unavailable' : 'Loading'
  // A failed refetch keeps the last value, so say so rather than passing it off as current.
  const isStale = value !== undefined && balance.isError

  return (
    <Receipt>
      <Label>Network fees</Label>
      <Leader label="SOL balance" value={balanceText} strong />
      <Mono style={{ color: p.mute, fontSize: 12, lineHeight: 17 }}>{words.walletSol}</Mono>
      {isStale ? <Mono style={{ color: p.mute, fontSize: 12 }}>Last known value. The refresh failed.</Mono> : null}
      {balance.isError ? <Notice title="Balance could not load" tone="warn">{formatError(balance.error)}</Notice> : null}
      <TextAction label={balance.isFetching ? 'Refreshing' : 'Refresh balance'} onPress={() => void balance.refetch()} />
    </Receipt>
  )
}
