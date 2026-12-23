import { router } from 'expo-router'
import { useState } from 'react'
import { Alert, View } from 'react-native'

import {
  allowAgain,
  removeEntry,
  removeHabit,
  setBudget,
  setCountry,
  setCurrency,
  useSpend,
} from '@/features/basket/data-access/spend-store'
import { AddSpend } from '@/features/basket/ui/add-spend'
import { InkButton, LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { CountryPicker, countryName } from '@/features/basket/ui/country-picker'
import { CurrencyPicker } from '@/features/basket/ui/currency-picker'
import { spendMoney, usdc } from '@/features/basket/ui/money'
import { Label, Leader, Mono, Receipt, Rule, Serif, usePaper } from '@/features/basket/ui/paper'
import { MAX_BUDGET_MICROS, MICROS, MIN_BUDGET_MICROS, buyBlock, weekKey } from '@/features/basket/util/basket'
import { useCatalog } from '@/features/basket/ui/company-picker'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'

// Everything the basket is built from, in one place: currency, weekly amount, habits, one-offs, country, never list.
export function BasketFeatureSpend() {
  const spend = useSpend()
  const p = usePaper()
  const catalog = useCatalog()
  const [adding, setAdding] = useState<'habit' | 'entry' | null>(null)
  const [today] = useState(() => Date.now())
  const [changingCurrency, setChangingCurrency] = useState(false)
  const [changingCountry, setChangingCountry] = useState(false)
  const { currency } = spend
  const dollars = spend.budgetMicros / MICROS
  const week = weekKey(today)
  const entries = spend.entries.filter((e) => weekKey(e.at) === week)
  const nameOf = (id: string) => catalog.data?.companies.find((c) => c.id === id)?.name ?? id
  const blocked = buyBlock(spend.country)

  function changeCurrency(code: string) {
    if (code === currency) return setChangingCurrency(false)
    const has = spend.entries.length > 0 || spend.habits.length > 0
    const apply = () => {
      setCurrency(code, { clear: true })
      setChangingCurrency(false)
    }
    if (!has) return apply()
    Alert.alert('Switch to ' + code + '?', 'Amounts in two currencies are never added, so your recorded spending is cleared.', [
      { text: 'Keep ' + currency },
      { onPress: apply, style: 'destructive', text: 'Clear and switch' },
    ])
  }

  function setDollars(n: number) {
    setBudget(Math.min(MAX_BUDGET_MICROS, Math.max(MIN_BUDGET_MICROS, n * MICROS)))
  }

  return (
    <ShellUiPage>
      <Serif accessibilityRole="header" style={{ fontSize: 28, fontWeight: '700' }}>
        What you spend on
      </Serif>

      <Receipt>
        <Label>Weekly amount</Label>
        <View style={{ alignItems: 'center', flexDirection: 'row', gap: 12 }}>
          <LineButton disabled={dollars <= 1} label="Less" onPress={() => setDollars(dollars - 1)} />
          <Mono accessibilityLabel={`${dollars} dollars a week`} style={{ flex: 1, fontSize: 28, fontWeight: '800', textAlign: 'center' }}>${dollars}</Mono>
          <LineButton disabled={dollars >= 100} label="More" onPress={() => setDollars(dollars + 1)} />
        </View>
        <Mono style={{ color: p.mute, fontSize: 12 }}>USDC, split across your companies each Friday.</Mono>
      </Receipt>

      {currency ? (
        <Receipt>
          <Label>Habits, in {currency}</Label>
          {spend.habits.length === 0 ? <Mono style={{ color: p.mute, fontSize: 14 }}>No habits yet. Add the brands you pay for every week or month.</Mono> : null}
          {spend.habits.map((h) => (
            <View key={h.id} style={{ gap: 4 }}>
              <Leader label={h.name} sub={h.every === 'week' ? 'every week' : 'every month'} value={spendMoney(h.amountCents, currency)} />
              <TextAction danger label={`Remove ${h.name}`} onPress={() => removeHabit(h.id)} />
            </View>
          ))}
          <Rule />
          <Label>Bought this week</Label>
          {entries.length === 0 ? <Mono style={{ color: p.mute, fontSize: 14 }}>Nothing yet. Scan a barcode and tap &quot;I bought this&quot;, or paste a statement.</Mono> : null}
          {entries.map((e) => (
            <View key={e.id} style={{ gap: 4 }}>
              <Leader label={e.name} sub={new Date(e.at).toLocaleDateString()} value={spendMoney(e.amountCents, currency)} />
              <TextAction danger label={`Remove ${e.name}`} onPress={() => removeEntry(e.id)} />
            </View>
          ))}
        </Receipt>
      ) : (
        <Notice title="Pick your currency first" tone="warn">Every amount you record uses one currency.</Notice>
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

      <Receipt>
        <Label>Currency</Label>
        <Mono style={{ fontSize: 16, fontWeight: '700' }}>{currency ?? 'Not set'}</Mono>
        {changingCurrency || !currency ? (
          <CurrencyPicker onPick={changeCurrency} value={currency} />
        ) : (
          <TextAction label="Change currency" onPress={() => setChangingCurrency(true)} />
        )}
        <Rule />
        <Label>Country</Label>
        <Mono style={{ fontSize: 16, fontWeight: '700' }}>{spend.country ? countryName(spend.country) : 'Not set'}</Mono>
        {blocked && spend.country ? <Notice title="Buying is off" tone="warn">{blocked}</Notice> : null}
        {changingCountry || !spend.country ? (
          <CountryPicker
            onPick={(c) => {
              setCountry(c)
              setChangingCountry(false)
            }}
            value={spend.country}
          />
        ) : (
          <TextAction label="Change country" onPress={() => setChangingCountry(true)} />
        )}
      </Receipt>

      {spend.never.length > 0 ? (
        <Receipt>
          <Label>Never buy</Label>
          {spend.never.map((id) => (
            <View key={id} style={{ gap: 2 }}>
              <Leader label={nameOf(id)} value="skipped" />
              <TextAction label={`Allow ${nameOf(id)} again`} onPress={() => allowAgain(id)} />
            </View>
          ))}
        </Receipt>
      ) : null}
      <Mono style={{ color: p.mute, fontSize: 12 }}>Your spending never leaves this phone. Only company ids are sent to price a basket. {usdc(spend.budgetMicros)} a week.</Mono>
    </ShellUiPage>
  )
}
