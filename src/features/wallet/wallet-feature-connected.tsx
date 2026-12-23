import type { Account, useMobileWallet } from '@wallet-ui/react-native-kit'
import { router } from 'expo-router'
import { View } from 'react-native'

import { LineButton } from '@/features/basket/ui/buttons'
import { WalletFeatureAccount } from '@/features/wallet/wallet-feature-account'
import { WalletFeatureBalance } from '@/features/wallet/wallet-feature-balance'

export function WalletFeatureConnected({
  account,
  wallet,
}: {
  account: Account
  wallet: ReturnType<typeof useMobileWallet>
}) {
  return (
    <View style={{ gap: 16 }}>
      <WalletFeatureAccount account={account} disconnect={wallet.disconnect} />
      <WalletFeatureBalance account={account} />
      <LineButton label="Activity" onPress={() => router.navigate('/wallet/activity')} />
    </View>
  )
}
