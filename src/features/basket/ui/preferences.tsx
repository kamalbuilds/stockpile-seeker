import { buyWords } from '@/features/basket/util/buy-gate'
import { useBuyGate } from '@/features/basket/ui/use-buy-gate'
import { useState } from 'react'
import { Alert } from 'react-native'

import { setBudget, setCountry, setCurrency, useSpend } from '@/features/basket/data-access/spend-store'
import { AmountStepper } from '@/features/basket/ui/amount-stepper'
import { Notice, TextAction } from '@/features/basket/ui/buttons'
import { countryName } from '@/features/basket/ui/countries'
import { CountryPicker } from '@/features/basket/ui/country-picker'
import { CurrencyPicker } from '@/features/basket/ui/currency-picker'
import { Label, Mono, Receipt, Rule, usePaper } from '@/features/basket/ui/paper'
import { MAX_BUDGET_MICROS, MICROS, MIN_BUDGET_MICROS } from '@/features/basket/util/basket'

// Weekly amount, spending currency and country: what every basket is built from.
export function Preferences() {
  const spend = useSpend()
  const p = usePaper()
  const [changingCurrency, setChangingCurrency] = useState(false)
  const [changingCountry, setChangingCountry] = useState(false)
  const { currency } = spend
  const dollars = spend.budgetMicros / MICROS
  const gate = useBuyGate()
  const words = buyWords(gate)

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
    <>
      {words.weeklyNote ? (
        <Receipt>
          <Label>Weekly amount</Label>
          <AmountStepper dollars={dollars} onChange={setDollars} />
          <Mono style={{ color: p.mute, fontSize: 12 }}>{words.weeklyNote}</Mono>
        </Receipt>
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
        {gate.state === 'refused' && spend.country ? <Notice title="Buying is off" tone="warn">{gate.reason}</Notice> : null}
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
    </>
  )
}
