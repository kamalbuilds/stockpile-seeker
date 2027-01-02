import { CoinGeckoAttribution } from '@/features/shelf/ui/coingecko-attribution'
import { buyWords } from '@/features/basket/util/buy-gate'
import { useBuyGate } from '@/features/basket/ui/use-buy-gate'
import { router } from 'expo-router'
import { useMemo, useState } from 'react'
import { Keyboard, TextInput, View } from 'react-native'

import { addEntry, useSpend } from '@/features/basket/data-access/spend-store'
import { InkButton, LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { useCatalog } from '@/features/basket/ui/company-picker'
import { CurrencyPicker } from '@/features/basket/ui/currency-picker'
import { useDraft } from '@/features/basket/ui/draft'
import { dayLabel, shortDate, spendMoney } from '@/features/basket/ui/money'
import { displayName } from '@/features/basket/ui/names'
import { Label, Leader, Mono, MONO, Receipt, Rule, usePaper } from '@/features/basket/ui/paper'
import { basketOpensAt, openWeek, weekKey } from '@/features/basket/util/basket'
import { periodDays, periodOf, readStatement, SKIP_WORDS, type StatementPeriod, type StatementRead, type StatementRow } from '@/features/basket/util/statement'
import type { Company } from '@/features/shelf/data-access/shelf-api'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'

type Read = StatementRead<Company>
type Row = StatementRow<Company>

const dayStart = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d, 12).getTime()
}

const dateText = (iso: string | null) => (iso ? shortDate(dayStart(iso)) : null)

// Paste text from a card or bank statement. It is read on this phone, nothing is saved until the user confirms.
// Every row is shown under the basket it counts toward, or as too old to add, and skipped lines can be opened.
export function BasketFeatureStatement() {
  const p = usePaper()
  const spend = useSpend()
  const catalog = useCatalog()
  const [text, setText, clearText] = useDraft('statement')
  const [read, setRead] = useState<Read | null>(null)
  const [left, setLeft] = useState<Set<number>>(new Set())
  const [showSkipped, setShowSkipped] = useState(false)
  const [saved, setSaved] = useState<{ open: number; next: number; old: number } | null>(null)
  const [now] = useState(() => Date.now())
  const { currency } = spend
  const words = buyWords(useBuyGate())
  const habitEvery = useMemo(() => new Map(spend.habits.map((h) => [h.assetId, h.every])), [spend.habits])

  if (!currency) {
    return (
      <ShellUiPage>
        <Notice title="Pick your spending currency first" tone="warn">
          Statements are read in one currency. Choose it in What you spend on.
        </Notice>
        <InkButton label="Choose currency" onPress={() => router.replace('/basket/spend')} />
      </ShellUiPage>
    )
  }

  const rows = read?.kind === 'ok' ? read.rows : []
  const skipped = read?.kind === 'ok' ? read.skipped : []
  const periods = rows.map((r) => periodOf(r.date, now, { openWeek, weekKey }))
  const nextOpens = dayLabel(basketOpensAt(now))
  const days = periodDays(now, { openWeek })
  const chosen = rows.flatMap((r, i) => (periods[i] !== 'old' && !left.has(i) ? [{ r, period: periods[i] }] : []))
  const total = chosen.reduce((s, c) => s + c.r.amountCents, 0)
  const countNow = chosen.filter((c) => c.period === 'open').length
  const listed = (period: StatementPeriod) => periods.filter((x) => x === period).length
  const old = listed('old')

  function run(picked?: string) {
    if (!currency) return
    Keyboard.dismiss()
    const next = readStatement(text, catalog.data?.companies ?? [], currency, { chosen: picked, now })
    setRead(next)
    setShowSkipped(false)
    setLeft(
      next.kind === 'ok'
        ? new Set(next.rows.flatMap((r, i) => (r.company && habitEvery.has(r.company.id) ? [i] : [])))
        : new Set(),
    )
  }

  function save() {
    for (const { r } of chosen) {
      addEntry({
        amountCents: r.amountCents,
        assetId: r.company?.id ?? null,
        at: r.date ? dayStart(r.date) : undefined,
        image: null,
        name: r.company ? displayName(r.company.id, r.company.name) : r.merchant,
      })
    }
    clearText()
    setSaved({ next: chosen.length - countNow, old, open: countNow })
  }

  if (saved) {
    return (
      <ShellUiPage>
        <Receipt>
          <Label>Added</Label>
          {saved.open > 0 ? <Leader label={words.statementNow} value={String(saved.open)} /> : null}
          {saved.next > 0 ? <Leader label={words.statementNext(nextOpens)} value={String(saved.next)} /> : null}
          {saved.old > 0 ? <Leader label="Too old, not added" value={String(saved.old)} /> : null}
        </Receipt>
        <InkButton label={words.statementBack} onPress={() => router.dismissTo('/basket')} />
        <LineButton label="Paste another statement" onPress={() => { setSaved(null); setRead(null); setLeft(new Set()) }} />
      </ShellUiPage>
    )
  }

  const section = (period: StatementPeriod, title: string, note: string) => {
    const mine = rows.flatMap((r, i) => (periods[i] === period ? [{ i, r }] : []))
    if (mine.length === 0) return null
    return (
      <Receipt key={period}>
        <Label>{title}</Label>
        <Mono style={{ color: p.mute, fontSize: 12, lineHeight: 17 }}>{note}</Mono>
        {mine.map(({ i, r }) => (period === 'old' ? <OldRow key={i} r={r} currency={currency} /> : (
          <ChosenRow
            key={i}
            currency={currency}
            habit={r.company ? habitEvery.get(r.company.id) : undefined}
            off={left.has(i)}
            onToggle={() => {
              const n = new Set(left)
              if (n.has(i)) n.delete(i)
              else n.add(i)
              setLeft(n)
            }}
            r={r}
          />
        )))}
      </Receipt>
    )
  }

  return (
    <ShellUiPage>
      <Mono style={{ color: p.mute, fontSize: 13, lineHeight: 19 }}>
        Copy lines from your card or bank app and paste them here. They are read on this phone and nothing is saved until you confirm. Amounts are read in {currency}.
      </Mono>
      <TextInput
        accessibilityLabel="Statement text"
        autoCorrect={false}
        multiline
        onChangeText={(t) => {
          setText(t)
          setRead(null)
        }}
        placeholder={'12 Dec  COSTCO WHOLESALE  42.10\n14 Dec  NETFLIX.COM  15.49'}
        placeholderTextColor={p.mute}
        style={{ borderColor: p.rule, borderRadius: 10, borderWidth: 1, color: p.ink, fontFamily: MONO, fontSize: 14, minHeight: 140, padding: 12, textAlignVertical: 'top' }}
        value={text}
      />
      <InkButton busy={catalog.isPending} disabled={!text.trim() || (catalog.isError && !catalog.data)} label="Read statement" onPress={() => run()} />
      {catalog.isError && !catalog.data ? <Notice title="Can't match companies right now" tone="warn">Check your connection and reopen this screen.</Notice> : null}

      {read?.kind === 'refused' ? <Notice title="Not added" tone="bad">{read.message}</Notice> : null}

      {read?.kind === 'ask' ? (
        <View style={{ gap: 10 }}>
          <Notice title="One question" tone="warn">{read.message}</Notice>
          <CurrencyPicker value={null} onPick={run} />
        </View>
      ) : null}

      {read?.kind === 'ok' && rows.length === 0 ? (
        <Notice title="No spending found" tone="warn">Paste lines that show a merchant and an amount.</Notice>
      ) : null}

      {rows.length > 0 ? (
        <Notice title={`Found ${rows.length} spending line${rows.length > 1 ? 's' : ''}`} tone="ink">
          {[
            listed('open') > 0 ? words.statementNowCount(listed('open')) : null,
            listed('next') > 0 ? words.statementNextCount(listed('next'), nextOpens) : null,
            old > 0 ? `${old} too old to add.` : null,
            left.size > 0 ? `${left.size} left out, tap Add this on a row to include it.` : null,
          ]
            .filter(Boolean)
            .join(' ')}
        </Notice>
      ) : null}

      {section('open', words.statementNowTitle, `Dated ${dateText(days.openFrom)} to ${dateText(days.openTo)}.`)}
      {section('next', words.statementNextTitle(nextOpens), words.statementNextSub(dateText(days.nextFrom)))}
      {section('old', 'Too old, not added', words.statementOld)}

      {skipped.length > 0 ? (
        <View style={{ gap: 6 }}>
          <Mono style={{ fontSize: 14, fontWeight: '700' }}>{`${skipped.length} line${skipped.length > 1 ? 's' : ''} skipped`}</Mono>
          <TextAction label={showSkipped ? 'Hide skipped lines' : 'See skipped lines'} onPress={() => setShowSkipped(!showSkipped)} />
          {showSkipped ? (
            <Receipt>
              {skipped.map((s, i) => (
                <Leader key={i} label={s.merchant} sub={[dateText(s.date), SKIP_WORDS[s.reason]].filter(Boolean).join('. ')} value={spendMoney(s.amountCents, currency)} />
              ))}
            </Receipt>
          ) : null}
        </View>
      ) : null}

      {chosen.length > 0 ? (
        <>
          <Rule dashed={false} />
          <InkButton label={`Add ${chosen.length} for ${spendMoney(total, currency)}`} onPress={save} />
        </>
      ) : null}
      <CoinGeckoAttribution what="Company names and logos" />
    </ShellUiPage>
  )
}

function rowSub(r: Row, habit?: 'week' | 'month') {
  return [
    dateText(r.date),
    r.company ? (r.company.onSolana ? r.company.symbol.toUpperCase() : 'counts toward the index') : 'no company match',
    habit ? `already a ${habit === 'week' ? 'weekly' : 'monthly'} habit` : null,
  ]
    .filter(Boolean)
    .join('  ')
}

function ChosenRow({ r, currency, habit, off, onToggle }: { r: Row; currency: string; habit?: 'week' | 'month'; off: boolean; onToggle: () => void }) {
  return (
    <View style={{ gap: 6, opacity: off ? 0.5 : 1 }}>
      <Leader label={r.company ? displayName(r.company.id, r.company.name) : r.merchant} sub={rowSub(r, habit)} value={spendMoney(r.amountCents, currency)} />
      <LineButton label={off ? 'Add this' : 'Leave out'} onPress={onToggle} />
    </View>
  )
}

function OldRow({ r, currency }: { r: Row; currency: string }) {
  return <Leader label={r.company ? displayName(r.company.id, r.company.name) : r.merchant} sub={rowSub(r)} value={spendMoney(r.amountCents, currency)} />
}
