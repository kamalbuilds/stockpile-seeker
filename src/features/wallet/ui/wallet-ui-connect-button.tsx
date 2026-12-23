import { useState, type PropsWithChildren } from 'react'
import { Linking, View } from 'react-native'

import { InkButton, LineButton, Notice } from '@/features/basket/ui/buttons'
import { CLOSED_WALLET, friendlyError, NO_WALLET } from '@/features/shell/util/friendly-error'

export const GET_A_WALLET_URL = 'https://solana.com/wallets'

// Connects the wallet app and says in place, in plain words, why it did not.
export function WalletUiConnectButton({ children = 'Connect wallet', connect }: PropsWithChildren<{ connect: () => Promise<unknown> }>) {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)

  async function handleConnect() {
    setBusy(true)
    setFailure(null)
    try {
      await connect()
    } catch (error) {
      setFailure(friendlyError(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <View style={{ gap: 12 }}>
      {failure ? (
        <Notice title={failure === CLOSED_WALLET ? 'Wallet closed' : 'Could not connect'} tone="warn">
          {failure}
        </Notice>
      ) : null}
      <InkButton busy={busy} label={String(children)} onPress={() => void handleConnect()} />
      {failure === NO_WALLET ? <LineButton label="Get a wallet" onPress={() => void Linking.openURL(GET_A_WALLET_URL)} /> : null}
    </View>
  )
}
