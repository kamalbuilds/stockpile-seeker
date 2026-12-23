import { Account } from '@wallet-ui/react-native-kit'
import { useState } from 'react'

import { LineButton, Notice } from '@/features/basket/ui/buttons'
import { Label, Leader, Mono, Receipt, Stamp } from '@/features/basket/ui/paper'
import { useGetPrimarySkrDomain } from '@/features/wallet/data-access/use-get-primary-skr-domain'
import { useHasSeekerGenesisToken } from '@/features/wallet/data-access/use-has-seeker-genesis-token'
import { ellipsify } from '@/features/wallet/util/ellipsify'
import { formatError } from '@/features/wallet/util/format-error'

export function WalletFeatureAccount({ account, disconnect }: { account: Account; disconnect: () => Promise<void> }) {
  const label = account.label ?? 'Mobile wallet'
  const [isDisconnecting, setIsDisconnecting] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const { data: skrDomain } = useGetPrimarySkrDomain(account.address)
  const { data: isSeekerVerified } = useHasSeekerGenesisToken(account.address)

  async function handleDisconnect() {
    if (isDisconnecting) return
    setIsDisconnecting(true)
    setFailure(null)
    try {
      await disconnect()
    } catch (error) {
      setFailure(formatError(error))
    } finally {
      setIsDisconnecting(false)
    }
  }

  return (
    <Receipt>
      <Label>Connected wallet</Label>
      <Leader label={label} value={skrDomain ?? ellipsify(account.address)} strong />
      {skrDomain ? <Mono style={{ fontSize: 12 }}>{ellipsify(account.address)}</Mono> : null}
      {isSeekerVerified ? <Stamp text="SEEKER VERIFIED" /> : null}
      {failure ? <Notice title="Could not disconnect" tone="warn">{failure}</Notice> : null}
      <LineButton disabled={isDisconnecting} label="Disconnect wallet" onPress={() => void handleDisconnect()} />
    </Receipt>
  )
}
