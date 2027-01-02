import { CoinGeckoAttribution } from '@/features/shelf/ui/coingecko-attribution'
import { buyWords } from '@/features/basket/util/buy-gate'
import { useBuyGate } from '@/features/basket/ui/use-buy-gate'
import { getLocales } from 'expo-localization'
import { useState } from 'react'
import { View } from 'react-native'

import { removeHabit, setBudget, setCountry, setCurrency, useSpend } from '@/features/basket/data-access/spend-store'
import { AddSpend } from '@/features/basket/ui/add-spend'
import { AmountStepper } from '@/features/basket/ui/amount-stepper'
import { Chip, InkButton, LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { CountryPicker, deviceCountry } from '@/features/basket/ui/country-picker'
import { countryName } from '@/features/basket/ui/countries'
import { CurrencyPicker } from '@/features/basket/ui/currency-picker'
import { EVERYDAY } from '@/features/basket/ui/everyday'
import { EverydayPicker } from '@/features/basket/ui/everyday-picker'
import { leftOutLines } from '@/features/basket/ui/left-out'
import { spendMoney, usdc } from '@/features/basket/ui/money'
import { displayName } from '@/features/basket/ui/names'
import { Label, Leader, Mono, Receipt, Rule, Serif, usePaper } from '@/features/basket/ui/paper'
import { finishSetup } from '@/features/basket/ui/setup-flag'
import { MAX_BUDGET_MICROS, MICROS, MIN_BUDGET_MICROS, planBasket, weekKey } from '@/features/basket/util/basket'
import { CURRENCIES } from '@/features/basket/util/statement'
import { wrapMain, wrapRow } from '@/features/shell/ui/wrap-row'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'

const PRESETS = [5, 10, 25, 50]

function deviceCurrency() {
  const own = getLocales()[0]?.currencyCode
  return own && (CURRENCIES as readonly string[]).includes(own) ? own : 'USD'
}

// Three short steps: your money and country, the brands you pay for, a weekly amount. Both choices on step one start filled from the phone, so a person can finish in a handful of taps.
export function BasketFeatureSetup() {
  const spend = useSpend()
  const p = usePaper()
  const [adding, setAdding] = useState(false)
  const [today] = useState(() => Date.now())
  const [at, setStep] = useState(spend.currency && spend.country ? (spend.habits.length ? 2 : 1) : 0)
  const [custom, setCustom] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [cur, setCur] = useState(spend.currency ?? deviceCurrency())
  const [country, setLocalCountry] = useState<string | null>(spend.country ?? deviceCountry())
  const [changingCurrency, setChangingCurrency] = useState(false)
  const [changingCountry, setChangingCountry] = useState(false)
  const currency = spend.currency
  const dollars = spend.budgetMicros / MICROS
  // The country on screen, which on a first run is not saved yet.
  const gate = useBuyGate(country)
  const words = buyWords(gate)
  // The weekly amount is only about buying, so it is left out only where buying is refused. A country still being
  // checked keeps all three steps.
  const short = gate.state === 'refused' && !!country
  const step = at === 2 && short ? 1 : at

  function save(write: () => void) {
    try {
      write()
      setError(null)
      return true
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save that. Try again.')
      return false
    }
  }

  function start() {
    if (!country) return
    if (save(() => (setCurrency(cur, { clear: true }), setCountry(country)))) setStep(1)
  }

  function setDollars(n: number) {
    const micros = Math.min(MAX_BUDGET_MICROS, Math.max(MIN_BUDGET_MICROS, Math.round(n) * MICROS))
    setBudget(micros)
  }

  const names = new Map(spend.habits.map((h) => [h.assetId ?? '', displayName(h.assetId, h.name)]))
  const extra = spend.habits.filter((h) => !EVERYDAY.some((e) => e.id === h.assetId))
  let preview: ReturnType<typeof planBasket> | null = null
  let leftOut: string[] = []
  if (step === 2 && currency) {
    try {
      const input = { budgetMicros: spend.budgetMicros, currency, entries: spend.entries, habits: spend.habits, week: weekKey(today) }
      preview = planBasket(input)
      leftOut = leftOutLines(input, preview, (id) => names.get(id) ?? id)
    } catch {
      preview = null
    }
  }

  return (
    <ShellUiPage>
      <View style={{ gap: 6 }}>
        <Label>Step {step + 1} of {short ? 2 : 3}</Label>
        <Serif accessibilityRole="header" style={{ fontSize: 30, fontWeight: '700', lineHeight: 36 }}>
          {step === 0 ? 'Your money, your country' : step === 1 ? 'What do you already pay for?' : 'How much each Friday?'}
        </Serif>
        <Mono style={{ color: p.mute, fontSize: 14, lineHeight: 20 }}>
          {step === 0
            ? 'Every amount you record uses this one currency. It stays on your phone.'
            : step === 1
              ? words.setupBrands
              : 'Your Friday basket splits this amount across what you spent on.'}
        </Mono>
      </View>

      {step === 0 ? (
        <View style={{ gap: 16 }}>
          <Receipt>
            <Label>Currency</Label>
            {changingCurrency ? (
              <CurrencyPicker
                onPick={(c) => {
                  setCur(c)
                  save(() => setCurrency(c, { clear: true }))
                  setChangingCurrency(false)
                }}
                value={cur}
              />
            ) : (
              <View style={wrapRow}>
                <Chip label={cur} on onPress={() => setChangingCurrency(true)} />
                <TextAction label="Change currency" onPress={() => setChangingCurrency(true)} />
              </View>
            )}
            <Rule />
            <Label>Where you live</Label>
            {changingCountry || !country ? (
              <CountryPicker
                onPick={(c) => {
                  setLocalCountry(c)
                  save(() => setCountry(c))
                  setChangingCountry(false)
                }}
                value={country}
              />
            ) : (
              <View style={wrapRow}>
                <View style={wrapMain}>
                  <Mono style={{ fontSize: 16, fontWeight: '700' }}>{countryName(country)}</Mono>
                </View>
                <TextAction label="Change country" onPress={() => setChangingCountry(true)} />
              </View>
            )}
          </Receipt>
          {gate.state === 'refused' && country ? <Notice title="Buying is off" tone="warn">{gate.reason}</Notice> : null}
          {error ? <Notice title="Not saved" tone="bad">{error}</Notice> : null}
          <InkButton disabled={!country} label="Continue" onPress={start} />
        </View>
      ) : null}

      {step === 1 && currency ? (
        <View style={{ gap: 16 }}>
          <EverydayPicker currency={currency} />
          {extra.length > 0 ? (
            <Receipt>
              <Label>Also in your week</Label>
              {extra.map((h) => (
                <View key={h.id} style={{ gap: 4 }}>
                  <Leader label={displayName(h.assetId, h.name)} sub={h.every === 'week' ? 'every week' : 'every month'} value={spendMoney(h.amountCents, currency)} />
                  <TextAction danger label={`Remove ${displayName(h.assetId, h.name)}`} onPress={() => removeHabit(h.id)} />
                </View>
              ))}
            </Receipt>
          ) : null}
          {adding ? (
            <AddSpend cadences={['week', 'month']} chosen={spend.habits.map((h) => h.assetId ?? '')} currency={currency} onDone={() => setAdding(false)} />
          ) : (
            <LineButton label="Search another brand" onPress={() => setAdding(true)} />
          )}
          <Mono style={{ color: p.mute, fontSize: 13 }}>Change any amount later in What you spend on.</Mono>
          {short ? (
            <InkButton label="Done" onPress={finishSetup} />
          ) : (
            <InkButton disabled={spend.habits.length === 0} label="Next: weekly amount" onPress={() => setStep(2)} />
          )}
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
            <AmountStepper dollars={dollars} onChange={setDollars} />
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
          {leftOut.length > 0 ? (
            <Notice title="Left out of this basket" tone="warn">
              {leftOut.join('\n')}
            </Notice>
          ) : null}
          <InkButton label="Make my first basket" onPress={finishSetup} />
          <LineButton label="Back" onPress={() => setStep(1)} />
        </View>
      ) : null}
      <CoinGeckoAttribution what="Company names and logos" />
    </ShellUiPage>
  )
}
