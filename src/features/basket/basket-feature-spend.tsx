import { CoinGeckoAttribution } from '@/features/shelf/ui/coingecko-attribution'
import { buyWords } from '@/features/basket/util/buy-gate'
import { useBuyGate } from '@/features/basket/ui/use-buy-gate'
import { router } from 'expo-router'
import { useState } from 'react'
import { Alert, View } from 'react-native'

import { allowAgain, removeEntry, removeHabit, useSpend } from '@/features/basket/data-access/spend-store'
import { AddSpend } from '@/features/basket/ui/add-spend'
import { InkButton, LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { useCatalog } from '@/features/basket/ui/company-picker'
import { dayLabel, shortDate, spendMoney } from '@/features/basket/ui/money'
import { displayName } from '@/features/basket/ui/names'
import { Label, Leader, Mono, Receipt, Rule, usePaper } from '@/features/basket/ui/paper'
import { basketOpensAt, openWeek, weekKey, type Entry } from '@/features/basket/util/basket'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'

// Everything the basket is built from: habits, one-offs and the never list. Amount, currency and country live in Settings.
export function BasketFeatureSpend() {
  const spend = useSpend()
  const p = usePaper()
  const catalog = useCatalog()
  const [adding, setAdding] = useState<'habit' | 'entry' | null>(null)
  const [now] = useState(() => Date.now())
  const { currency } = spend
  const words = buyWords(useBuyGate())
  const open = openWeek(now)
  const next = weekKey(now)
  const nameOf = (id: string) => {
    const c = catalog.data?.companies.find((x) => x.id === id)
    return c ? displayName(c.id, c.name) : id
  }

  function confirmRemove(label: string, remove: () => void) {
    Alert.alert('Remove ' + label + '?', 'It is no longer counted.', [
      { text: 'Keep it' },
      { onPress: remove, style: 'destructive', text: 'Remove' },
    ])
  }

  const entryRows = (list: Entry[]) =>
    list.map((e) => (
      <View key={e.id} style={{ gap: 4 }}>
        <Leader label={displayName(e.assetId, e.name)} sub={shortDate(e.at)} value={spendMoney(e.amountCents, e.currency)} />
        <TextAction danger label={`Remove ${displayName(e.assetId, e.name)}`} onPress={() => confirmRemove(displayName(e.assetId, e.name), () => removeEntry(e.id))} />
      </View>
    ))
  const group = (title: string, note: string, list: Entry[]) =>
    list.length === 0 ? null : (
      <View key={title} style={{ gap: 6 }}>
        <Label>{title}</Label>
        <Mono style={{ color: p.mute, fontSize: 12 }}>{note}</Mono>
        {entryRows(list)}
      </View>
    )
  const inOpen = spend.entries.filter((e) => weekKey(e.at) === open)
  const inNext = spend.entries.filter((e) => weekKey(e.at) === next)
  const older = spend.entries.filter((e) => weekKey(e.at) !== open && weekKey(e.at) !== next)

  return (
    <ShellUiPage>
      {currency ? (
        <Receipt>
          <Label>Habits, in {currency}</Label>
          {spend.habits.length === 0 ? <Mono style={{ color: p.mute, fontSize: 14 }}>No habits yet. Add the brands you pay for every week or month.</Mono> : null}
          {spend.habits.map((h) => (
            <View key={h.id} style={{ gap: 4 }}>
              <Leader label={displayName(h.assetId, h.name)} sub={h.every === 'week' ? 'every week' : 'every month'} value={spendMoney(h.amountCents, currency)} />
              <TextAction danger label={`Remove ${displayName(h.assetId, h.name)}`} onPress={() => confirmRemove(displayName(h.assetId, h.name), () => removeHabit(h.id))} />
            </View>
          ))}
          <Rule />
          {spend.entries.length === 0 ? (
            <>
              <Label>Bought</Label>
              <Mono style={{ color: p.mute, fontSize: 14 }}>Nothing yet. Scan a barcode and tap &quot;I bought this&quot;, or paste a statement.</Mono>
            </>
          ) : null}
          {group(words.spendNow.title, words.spendNow.sub, inOpen)}
          {group(words.spendNext(dayLabel(basketOpensAt(now))).title, words.spendNext(dayLabel(basketOpensAt(now))).sub, inNext)}
          {group('Older, not counted', words.spendOlder, older)}
        </Receipt>
      ) : (
        <Notice title="Pick your currency first" tone="warn">Every amount you record uses one currency. Set it in Settings.</Notice>
      )}

      {currency && adding ? (
        <AddSpend
          cadences={adding === 'habit' ? ['week', 'month'] : ['once']}
          chosen={adding === 'habit' ? spend.habits.map((h) => h.assetId ?? '') : []}
          currency={currency}
          onDone={() => setAdding(null)}
        />
      ) : currency ? (
        <View style={{ gap: 10 }}>
          <InkButton label="Add a habit" onPress={() => setAdding('habit')} />
          <LineButton label="Add something I bought" onPress={() => setAdding('entry')} />
          <LineButton label="Paste a statement" onPress={() => router.push('/basket/statement')} />
        </View>
      ) : null}

      {spend.never.length > 0 ? (
        <Receipt>
          <Label>Left out every week</Label>
          {spend.never.map((id) => (
            <View key={id} style={{ gap: 2 }}>
              <Leader label={nameOf(id)} value="skipped" />
              <TextAction label={`Allow ${nameOf(id)} again`} onPress={() => allowAgain(id)} />
            </View>
          ))}
        </Receipt>
      ) : null}
      <View style={{ gap: 4 }}>
        <Mono style={{ color: p.mute, fontSize: 12 }}>{`Your record of spending stays on this phone. To price a basket, the company ids, the amount for each and your country are sent.`}</Mono>
        <TextAction label="Change amount, currency or country in Settings" onPress={() => router.navigate('/settings')} />
      </View>
      <CoinGeckoAttribution what="Company names and logos" />
    </ShellUiPage>
  )
}
