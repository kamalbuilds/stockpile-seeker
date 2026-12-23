import { useState } from 'react'
import { View } from 'react-native'

import { removeHabit, setBudget, setCurrency, useSpend } from '@/features/basket/data-access/spend-store'
import { AddSpend } from '@/features/basket/ui/add-spend'
import { Chip, InkButton, LineButton, Notice } from '@/features/basket/ui/buttons'
import { CurrencyPicker } from '@/features/basket/ui/currency-picker'
import { spendMoney, usdc } from '@/features/basket/ui/money'
import { Label, Leader, Mono, Receipt, Rule, Serif, usePaper } from '@/features/basket/ui/paper'
import { finishSetup } from '@/features/basket/ui/setup-flag'
import { MAX_BUDGET_MICROS, MICROS, MIN_BUDGET_MICROS, planBasket, weekKey } from '@/features/basket/util/basket'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'

const PRESETS = [5, 10, 25, 50]

// Three short steps: your currency, the brands you pay for, a weekly amount. Ends on a real basket.
export function BasketFeatureSetup() {
  const spend = useSpend()
  const p = usePaper()
  const [adding, setAdding] = useState(false)
  const [today] = useState(() => Date.now())
  const [step, setStep] = useState(spend.currency ? (spend.habits.length ? 2 : 1) : 0)
  const [custom, setCustom] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const currency = spend.currency
  const dollars = spend.budgetMicros / MICROS

  function pickCurrency(code: string) {
    try {
      setCurrency(code, { clear: true })
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not set currency')
    }
  }

  function setDollars(n: number) {
    const micros = Math.min(MAX_BUDGET_MICROS, Math.max(MIN_BUDGET_MICROS, Math.round(n) * MICROS))
    setBudget(micros)
  }

  const names = new Map(spend.habits.map((h) => [h.assetId ?? '', h.name]))
  let preview: ReturnType<typeof planBasket> | null = null
  if (step === 2 && currency) {
    try {
      preview = planBasket({ budgetMicros: spend.budgetMicros, currency, entries: spend.entries, habits: spend.habits, week: weekKey(today) })
    } catch {
      preview = null
    }
  }

  return (
    <ShellUiPage>
      <View style={{ gap: 6 }}>
        <Label>Step {step + 1} of 3</Label>
        <Serif accessibilityRole="header" style={{ fontSize: 30, fontWeight: '700', lineHeight: 36 }}>
          {step === 0 ? 'Which money do you spend in?' : step === 1 ? 'What do you already pay for?' : 'How much each Friday?'}
        </Serif>
        <Mono style={{ color: p.mute, fontSize: 14, lineHeight: 20 }}>
          {step === 0
            ? 'Every amount you record uses this one currency. It stays on your phone.'
            : step === 1
              ? 'Pick the brands in your week. Each Friday you own a piece of them.'
              : 'Your Friday basket splits this amount across what you spent on.'}
        </Mono>
      </View>

      {step === 0 ? (
        <View style={{ gap: 16 }}>
          <CurrencyPicker onPick={pickCurrency} value={currency} />
          {error ? <Notice title="Currency not changed" tone="bad">{error}</Notice> : null}
          <InkButton disabled={!currency} label="Continue" onPress={() => setStep(1)} />
        </View>
      ) : null}

      {step === 1 && currency ? (
        <View style={{ gap: 16 }}>
          {spend.habits.length > 0 ? (
            <Receipt>
              <Label>Your week so far</Label>
              {spend.habits.map((h) => (
                <View key={h.id} style={{ gap: 4 }}>
                  <Leader label={h.name} sub={h.every === 'week' ? 'every week' : 'every month'} value={spendMoney(h.amountCents, currency)} />
                  <LineButton danger label={`Remove ${h.name}`} onPress={() => removeHabit(h.id)} />
                </View>
              ))}
            </Receipt>
          ) : null}
          {adding || spend.habits.length === 0 ? (
            <AddSpend cadences={['week', 'month']} chosen={spend.habits.map((h) => h.assetId ?? '')} currency={currency} onDone={() => setAdding(false)} />
          ) : (
            <LineButton label="Add another brand" onPress={() => setAdding(true)} />
          )}
          <InkButton disabled={spend.habits.length === 0} label="Next: weekly amount" onPress={() => setStep(2)} />
          <LineButton label="Back" onPress={() => setStep(0)} />
        </View>
      ) : null}

      {step === 2 && currency ? (
        <View style={{ gap: 16 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {PRESETS.map((n) => (
              <Chip key={n} label={`$${n}`} on={!custom && dollars === n} onPress={() => { setCustom(false); setDollars(n) }} />
            ))}
            <Chip label="Other" on={custom || !PRESETS.includes(dollars)} onPress={() => setCustom(true)} />
          </View>
          {custom || !PRESETS.includes(dollars) ? (
            <View style={{ alignItems: 'center', flexDirection: 'row', gap: 12 }}>
              <LineButton disabled={dollars <= 1} label="Less" onPress={() => setDollars(dollars - 1)} />
              <Mono accessibilityLabel={`${dollars} dollars a week`} style={{ flex: 1, fontSize: 28, fontWeight: '800', textAlign: 'center' }}>${dollars}</Mono>
              <LineButton disabled={dollars >= 100} label="More" onPress={() => setDollars(dollars + 1)} />
            </View>
          ) : null}
          <Mono style={{ color: p.mute, fontSize: 13 }}>Between $1 and $100 in USDC. You approve every basket yourself.</Mono>

          {preview && (preview.legs.length > 0 || preview.indexMicros > 0) ? (
            <Receipt>
              <Label>Your first basket</Label>
              {preview.legs.map((l) => (
                <Leader key={l.assetId} label={names.get(l.assetId) ?? l.assetId} sub={`from your ${spendMoney(l.spendCents, currency)} a week`} value={usdc(l.micros)} />
              ))}
              {preview.indexMicros > 0 ? (
                <Leader label="S&P 500" sub="spending with no listed company" value={usdc(preview.indexMicros)} />
              ) : null}
              <Rule />
              <Leader strong label="Total" value={usdc(spend.budgetMicros)} />
            </Receipt>
          ) : null}
          <InkButton label="Make my first basket" onPress={finishSetup} />
          <LineButton label="Back" onPress={() => setStep(1)} />
        </View>
      ) : null}
    </ShellUiPage>
  )
}
