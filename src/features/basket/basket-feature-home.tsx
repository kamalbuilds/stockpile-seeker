import { CoinGeckoAttribution } from '@/features/shelf/ui/coingecko-attribution'
import { buyWords } from '@/features/basket/util/buy-gate'
import { useBuyGate } from '@/features/basket/ui/use-buy-gate'
import { router } from 'expo-router'
import { useEffect, useState } from 'react'
import { View } from 'react-native'

import { BasketFeatureSetup } from '@/features/basket/basket-feature-setup'
import { resumePending, useOrders } from '@/features/basket/data-access/basket-orders'
import { useSpend } from '@/features/basket/data-access/spend-store'
import { LineButton, Notice, TextAction } from '@/features/basket/ui/buttons'
import { marketClosed } from '@/features/basket/ui/market'
import { dayLabel } from '@/features/basket/ui/money'
import { Mono, Serif, usePaper } from '@/features/basket/ui/paper'
import { OpenBasket } from '@/features/basket/ui/open-basket'
import { OrderReceipt } from '@/features/basket/ui/order-receipt'
import { ReminderCard } from '@/features/basket/ui/reminder-card'
import { UpdateNeeded, UpdateNote, useUpdateNeeded } from '@/features/basket/ui/update-needed'
import { useSetupDone } from '@/features/basket/ui/setup-flag'
import { basketOpensAt, openWeek } from '@/features/basket/util/basket'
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
  const [now, setNow] = useState(() => Date.now())
  const [signing, setSigning] = useState(false)
  const [dropped, setDropped] = useState(false)
  const week = openWeek(now)
  const gate = useBuyGate()
  const words = buyWords(gate)
  const update = useUpdateNeeded()
  const mine = orders.filter((o) => o.week === week && o.legs.length > 0)

  useEffect(() => {
    void resumePending().catch(() => undefined)
    const id = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(id)
  }, [])

  return (
    <ShellUiPage>
      <View style={{ gap: 4 }}>
        <Mono style={{ color: p.mute, fontSize: 12, letterSpacing: 1.6, textTransform: 'uppercase' }}>{dayLabel(now)}</Mono>
        <Serif accessibilityRole="header" style={{ fontSize: 30, fontWeight: '700' }}>{words.homeTitle}</Serif>
      </View>

      {marketClosed(now) && gate.state === 'allowed' ? (
        <Notice title="Wall Street is closed. Solana is open." tone="warn">
          Tokenized shares can price differently from the real share until the market opens.
        </Notice>
      ) : null}

      {mine.length > 0 && !signing ? (
        <OrderReceipt onDropped={() => setDropped(true)} orders={mine} />
      ) : update && gate.state === 'allowed' && !signing ? (
        <UpdateNeeded />
      ) : (
        <>
          {dropped ? <Notice title="Nothing was bought" tone="ink">You did not approve it in your wallet, so the basket was taken off the list. Your basket is open again below.</Notice> : null}
          <OpenBasket currency={currency} now={now} onSigning={setSigning} week={week} />
          {update && gate.state !== 'allowed' ? <UpdateNote /> : null}
        </>
      )}

      {mine.length > 0 && words.nextBasket(dayLabel(basketOpensAt(now))) ? <Mono style={{ color: p.mute, fontSize: 13 }}>{words.nextBasket(dayLabel(basketOpensAt(now)))}</Mono> : null}
      <ReminderCard />

      <View style={{ gap: 10 }}>
        <LineButton label="What you spend on" onPress={() => router.push('/basket/spend')} />
        <LineButton label="Past Fridays" onPress={() => router.push('/basket/history')} />
        <TextAction label="Paste a statement" onPress={() => router.push('/basket/statement')} />
      </View>
      <CoinGeckoAttribution what="Company names, logos and prices" />
    </ShellUiPage>
  )
}
