import { getExplorerUrl, useMobileWallet } from '@wallet-ui/react-native-kit'
import type { Account } from '@wallet-ui/react-native-kit'
import * as Linking from 'expo-linking'
import { Pressable, View } from 'react-native'

import { Notice, TextAction } from '@/features/basket/ui/buttons'
import { Label, Mono, Receipt, Rule, usePaper } from '@/features/basket/ui/paper'
import { useAppCluster } from '@/features/cluster/data-access/cluster-provider'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'
import { useGetTransactionSignatures } from '@/features/wallet/data-access/use-get-transaction-signatures'
import { WalletUiConnectButton } from '@/features/wallet/ui/wallet-ui-connect-button'
import { ellipsify } from '@/features/wallet/util/ellipsify'
import { formatError } from '@/features/wallet/util/format-error'

type WalletActivityGroup = {
  dateKey: string
  title: string
  transactions: WalletActivityTransaction[]
}

type WalletActivityTransaction = NonNullable<ReturnType<typeof useGetTransactionSignatures>['data']>[number]

const dateFormatter = new Intl.DateTimeFormat(undefined, {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
})

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric',
  minute: '2-digit',
})

function formatDate(blockTime: WalletActivityTransaction['blockTime']) {
  if (blockTime === null) {
    return 'Unknown date'
  }

  return dateFormatter.format(new Date(Number(blockTime) * 1000))
}

function formatTime(blockTime: WalletActivityTransaction['blockTime']) {
  if (blockTime === null) {
    return 'Time unavailable'
  }

  return timeFormatter.format(new Date(Number(blockTime) * 1000))
}

function getDateKey(blockTime: WalletActivityTransaction['blockTime']) {
  if (blockTime === null) {
    return 'unknown'
  }

  return new Date(Number(blockTime) * 1000).toISOString().slice(0, 10)
}

function groupTransactionsByDate(transactions: readonly WalletActivityTransaction[]) {
  return transactions.reduce<WalletActivityGroup[]>((groups, transaction) => {
    const dateKey = getDateKey(transaction.blockTime)
    const lastGroup = groups[groups.length - 1]

    if (lastGroup?.dateKey === dateKey) {
      lastGroup.transactions.push(transaction)
      return groups
    }

    groups.push({
      dateKey,
      title: formatDate(transaction.blockTime),
      transactions: [transaction],
    })
    return groups
  }, [])
}

function getTransactionStatus(transaction: WalletActivityTransaction): { label: string; tone: 'bad' | 'good' | 'ink' } {
  if (transaction.err) {
    return { label: 'Failed', tone: 'bad' }
  }

  if (transaction.confirmationStatus === 'finalized') {
    return { label: 'Done', tone: 'good' }
  }

  return { label: transaction.confirmationStatus === 'confirmed' ? 'Confirmed' : 'Pending', tone: 'ink' }
}

export function WalletFeatureActivity() {
  const wallet = useMobileWallet()
  const { account, connect } = wallet

  return (
    <ShellUiPage contentClassName="gap-4">
      {account ? <WalletFeatureActivityList account={account} /> : <WalletUiConnectButton connect={connect}>Connect wallet</WalletUiConnectButton>}
    </ShellUiPage>
  )
}

function WalletFeatureActivityList({ account }: { account: Account }) {
  const { cluster } = useAppCluster()
  const p = usePaper()
  const activity = useGetTransactionSignatures(account.address)
  const transactions = activity.data
  const groups = groupTransactionsByDate(transactions ?? [])
  // A failed refetch keeps the last list, so say so rather than passing it off as current.
  const isStale = transactions !== undefined && activity.isError

  return (
    <View style={{ gap: 16 }}>
      <Receipt torn={false}>
        <Label>Wallet activity</Label>
        <Mono style={{ color: p.mute, fontSize: 13, lineHeight: 19 }}>Your latest confirmed transactions.</Mono>
        {activity.isError ? <Notice title="Activity could not load" tone="warn">{formatError(activity.error)}</Notice> : null}
        <TextAction label={activity.isFetching ? 'Refreshing' : 'Refresh activity'} onPress={() => void activity.refetch()} />
      </Receipt>

      {activity.isLoading ? (
        <Mono style={{ color: p.mute, fontSize: 13 }}>Loading activity.</Mono>
      ) : transactions === undefined ? (
        // Without this branch a failed read falls through to the empty state and claims there is
        // no activity, which is indistinguishable from a genuinely empty history.
        <Mono style={{ color: p.mute, fontSize: 13 }}>Activity could not load.</Mono>
      ) : groups.length ? (
        <View style={{ gap: 16 }}>
          {isStale ? <Mono style={{ color: p.mute, fontSize: 12 }}>Last known activity. The refresh failed.</Mono> : null}
          {groups.map((group) => (
            <Receipt key={group.dateKey}>
              <Label>{group.title}</Label>
              {group.transactions.map((transaction, i) => {
                const explorerUrl = getExplorerUrl({
                  network: {
                    id: cluster.id,
                    url: cluster.url,
                  },
                  path: `/tx/${transaction.signature}`,
                  provider: 'solana',
                })
                const status = getTransactionStatus(transaction)

                return (
                  <View key={transaction.signature} style={{ gap: 6 }}>
                    {i > 0 ? <Rule /> : null}
                    <View style={{ alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 12, justifyContent: 'space-between' }}>
                      <Pressable
                        accessibilityHint="Opens this transaction in a block explorer."
                        accessibilityLabel={`Open transaction ${ellipsify(transaction.signature)}`}
                        accessibilityRole="link"
                        onPress={() => void Linking.openURL(explorerUrl)}
                        style={{ justifyContent: 'center', minHeight: 44 }}
                      >
                        <Mono style={{ fontSize: 14, fontWeight: '700', textDecorationLine: 'underline' }}>{ellipsify(transaction.signature)}</Mono>
                      </Pressable>
                      <Mono style={{ color: p.tone(status.tone), fontSize: 13, fontWeight: '800' }}>{status.label}</Mono>
                    </View>
                    <Mono style={{ color: p.mute, fontSize: 12 }}>{formatTime(transaction.blockTime)}</Mono>
                  </View>
                )
              })}
            </Receipt>
          ))}
        </View>
      ) : (
        <Mono style={{ color: p.mute, fontSize: 13 }}>No recent activity yet.</Mono>
      )}
    </View>
  )
}
