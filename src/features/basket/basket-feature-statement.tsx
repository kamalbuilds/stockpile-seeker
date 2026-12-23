import { router } from 'expo-router'
import { useMemo, useState } from 'react'
import { TextInput, View } from 'react-native'

import { addEntry, useSpend } from '@/features/basket/data-access/spend-store'
import { InkButton, LineButton, Notice } from '@/features/basket/ui/buttons'
import { useCatalog } from '@/features/basket/ui/company-picker'
import { spendMoney } from '@/features/basket/ui/money'
import { Label, Leader, Mono, MONO, Receipt, Serif, usePaper } from '@/features/basket/ui/paper'
import { readStatement, type StatementRead } from '@/features/basket/util/statement'
import type { Company } from '@/features/shelf/data-access/shelf-api'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'

type Read = StatementRead<Company>

const dayStart = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d, 12).getTime()
}

// Paste text from a card or bank statement. It is read on this phone, nothing is saved until the user confirms.
export function BasketFeatureStatement() {
  const p = usePaper()
  const spend = useSpend()
  const catalog = useCatalog()
  const [text, setText] = useState('')
  const [read, setRead] = useState<Read | null>(null)
  const [skipped, setSkipped] = useState<Set<number>>(new Set())
  const { currency } = spend
  const habitIds = useMemo(() => new Set(spend.habits.map((h) => h.assetId)), [spend.habits])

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

  function run(confirmed: boolean) {
    if (!currency) return
    const next = readStatement(text, catalog.data?.companies ?? [], currency, { confirmed })
    setRead(next)
    setSkipped(
      next.kind === 'ok'
        ? new Set(next.rows.flatMap((r, i) => (r.company && habitIds.has(r.company.id) ? [i] : [])))
        : new Set(),
    )
  }

  const rows = read?.kind === 'ok' ? read.rows : []
  const chosen = rows.filter((_, i) => !skipped.has(i))
  const total = chosen.reduce((s, r) => s + r.amountCents, 0)

  function save() {
    if (!currency) return
    for (const r of chosen) {
      addEntry({ amountCents: r.amountCents, assetId: r.company?.id ?? null, at: r.date ? dayStart(r.date) : undefined, image: null, name: r.company?.name ?? r.merchant })
    }
    router.replace('/basket')
  }

  return (
    <ShellUiPage>
      <Serif accessibilityRole="header" style={{ fontSize: 28, fontWeight: '700' }}>
        Paste a statement
      </Serif>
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
      <InkButton busy={catalog.isPending} disabled={!text.trim() || catalog.isError} label="Read statement" onPress={() => run(false)} />
      {catalog.isError ? <Notice title="Can't match companies right now" tone="warn">Check your connection and reopen this screen.</Notice> : null}

      {read?.kind === 'refused' ? <Notice title="Not added" tone="bad">{read.message}</Notice> : null}

      {read?.kind === 'ask' ? (
        <View style={{ gap: 10 }}>
          <Notice title="One question" tone="warn">{read.message}</Notice>
          <InkButton label={`Yes, it is in ${currency}`} onPress={() => run(true)} />
        </View>
      ) : null}

      {read?.kind === 'ok' && rows.length === 0 ? <Notice title="No spending found" tone="warn">Paste lines that show a merchant and an amount. Payments and refunds are skipped.</Notice> : null}

      {rows.length > 0 ? (
        <Receipt>
          <Label>Found {rows.length}, confirm what to add</Label>
          {rows.map((r, i) => {
            const off = skipped.has(i)
            const dup = !!r.company && habitIds.has(r.company.id)
            return (
              <View key={i} style={{ gap: 6, opacity: off ? 0.5 : 1 }}>
                <Leader
                  label={r.company?.name ?? r.merchant}
                  sub={[r.date, r.company ? (r.company.onSolana ? r.company.symbol.toUpperCase() : 'counts toward the index') : 'no company match', dup ? 'already a weekly habit' : null].filter(Boolean).join('  ')}
                  value={spendMoney(r.amountCents, currency)}
                />
                <LineButton
                  label={off ? 'Add this' : 'Leave out'}
                  onPress={() => {
                    const n = new Set(skipped)
                    if (off) n.delete(i)
                    else n.add(i)
                    setSkipped(n)
                  }}
                />
              </View>
            )
          })}
        </Receipt>
      ) : null}

      {chosen.length > 0 ? <InkButton label={`Add ${chosen.length} for ${spendMoney(total, currency)}`} onPress={save} /> : null}
    </ShellUiPage>
  )
}
