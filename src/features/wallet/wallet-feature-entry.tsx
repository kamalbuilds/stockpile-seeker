import { useBuyRefusal } from '@/features/basket/ui/use-buy-refusal'
import { useMobileWallet } from '@wallet-ui/react-native-kit'
import { Linking, View } from 'react-native'

import { LineButton } from '@/features/basket/ui/buttons'
import { Label, Mono, Receipt, Rule, Serif, usePaper } from '@/features/basket/ui/paper'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'
import { WalletUiConnectButton, GET_A_WALLET_URL } from '@/features/wallet/ui/wallet-ui-connect-button'
import { WalletFeatureConnected } from '@/features/wallet/wallet-feature-connected'

export function WalletFeatureEntry() {
  const wallet = useMobileWallet()
  const { account, connect } = wallet
  const p = usePaper()

  const refused = useBuyRefusal()

  return (
    <ShellUiPage contentClassName="gap-4">
      {account ? (
        <WalletFeatureConnected account={account} wallet={wallet} />
      ) : (
        <>
          <Receipt>
            <Label>What a wallet is for</Label>
            <Serif style={{ fontSize: 24, fontWeight: '700', lineHeight: 30 }}>Your stocks live in your wallet.</Serif>
            <Mono style={{ fontSize: 14, lineHeight: 21 }}>
              {refused
                ? 'A wallet is a free app that keeps your USDC and your tokenized stocks. Anything you sell is signed there.'
                : 'A wallet is a free app that keeps your USDC and every stock you buy. Each Friday basket is bought straight into it, and nothing moves until you approve it there.'}
            </Mono>
            <Rule />
            <Label>No wallet yet?</Label>
            <Mono style={{ color: p.mute, fontSize: 13, lineHeight: 19 }}>
              Pick one from the official Solana list, install it, then come back and connect.
            </Mono>
            <LineButton label="See wallets on solana.com" onPress={() => void Linking.openURL(GET_A_WALLET_URL)} />
          </Receipt>
          <View>
            <WalletUiConnectButton connect={connect}>Connect wallet</WalletUiConnectButton>
          </View>
        </>
      )}
    </ShellUiPage>
  )
}
