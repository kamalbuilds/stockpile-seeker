import { router } from 'expo-router'
import { useEffect, useState } from 'react'
import { View } from 'react-native'

import { BasketFeatureSetup } from '@/features/basket/basket-feature-setup'
import { resumePending, useOrders } from '@/features/basket/data-access/basket-orders'
import { useSpend } from '@/features/basket/data-access/spend-store'
import { LineButton, TextAction } from '@/features/basket/ui/buttons'
import { useCatalog } from '@/features/basket/ui/company-picker'
import { dayLabel } from '@/features/basket/ui/money'
import { displayName } from '@/features/basket/ui/names'
import { Mono, Serif, usePaper } from '@/features/basket/ui/paper'
import { OpenBasket } from '@/features/basket/ui/open-basket'
import { OrderReceipt, type NotSent } from '@/features/basket/ui/order-receipt'
import { ReminderCard } from '@/features/basket/ui/reminder-card'
import { useSetupDone } from '@/features/basket/ui/setup-flag'
import { basketOpensAt, buyBlock, openWeek } from '@/features/basket/util/basket'
import type { Skipped } from '@/features/basket/util/buy-basket'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'

// The tab people open every Friday: this period's basket, then the receipt of what it turned into.
export function BasketFeatureHome() {
  const done = useSetupDone()
  const spend = useSpend()
  if (!done || !spend.currency) return <BasketFeatureSetup />
  return <Basket currency={spend.currency} />
}

function Basket({ currency }: { currency: string }) {
  const p = usePaper()
  const orders = useOrders()
  const catalog = useCatalog()
  const [now, setNow] = useState(() => Date.now())
  const [notSent, setNotSent] = useState<NotSent[]>([])
  const [signing, setSigning] = useState(false)
  const week = openWeek(now)
  const blocked = buyBlock(useSpend().country)
  const mine = orders.filter((o) => o.week === week && o.legs.length > 0)

  useEffect(() => {
    void resumePending().catch(() => undefined)
    const id = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(id)
  }, [])

  const nameOf = (id: string) => {
    const c = catalog.data?.companies.find((x) => x.id === id)
    return c ? displayName(c.id, c.name) : id
  }
  const named = (s: Skipped[]) => s.map((x) => ({ name: nameOf(x.assetId), reason: x.reason }))

  return (
    <ShellUiPage>
      <View style={{ gap: 4 }}>
        <Mono style={{ color: p.mute, fontSize: 12, letterSpacing: 1.6, textTransform: 'uppercase' }}>{dayLabel(now)}</Mono>
        <Serif accessibilityRole="header" style={{ fontSize: 30, fontWeight: '700' }}>Buy a little of what you spend on</Serif>
      </View>

      {mine.length > 0 && !signing ? (
        <OrderReceipt notSent={notSent} onRetried={(s) => setNotSent(s)} orders={mine} />
      ) : (
        <OpenBasket currency={currency} now={now} onBought={(s) => setNotSent(named(s))} onSigning={setSigning} week={week} />
      )}

      {mine.length > 0 ? <Mono style={{ color: p.mute, fontSize: 13 }}>{`The next basket opens ${dayLabel(basketOpensAt(now))}.`}</Mono> : null}
      {blocked ? null : <ReminderCard />}

      <View style={{ gap: 10 }}>
        <LineButton label="What you spend on" onPress={() => router.push('/basket/spend')} />
        <LineButton label="Past Fridays" onPress={() => router.push('/basket/history')} />
        <TextAction label="Paste a statement" onPress={() => router.push('/basket/statement')} />
      </View>
    </ShellUiPage>
  )
}
