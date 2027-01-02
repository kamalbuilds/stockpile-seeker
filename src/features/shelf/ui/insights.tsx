import { Card } from 'heroui-native/card'
import { Linking, Pressable, Text, View } from 'react-native'

import { Label, Mono, usePaper } from '@/features/basket/ui/paper'
import type { Insights, Issuer, Part } from '@/features/shelf/data-access/shelf-api'
import { Candles } from '@/features/shelf/ui/candles'
import { compactUsd, pct, timeAgo, usd } from '@/features/shelf/util/format'
import { sharePrice, oneTokenIsOneShare } from '@/features/shelf/util/shares'

const ok = <T,>(p: Part<T> | undefined): T | null => (p?.ok ? p.data : null)

const Title = ({ children }: { children: string }) => <Label>{children}</Label>
const Body = ({ children }: { children: React.ReactNode }) => <Mono style={{ fontSize: 14, lineHeight: 21 }}>{children}</Mono>
const Note = ({ children }: { children: React.ReactNode }) => <MonoNote>{children}</MonoNote>
function MonoNote({ children }: { children: React.ReactNode }) {
  const p = usePaper()
  return <Mono style={{ color: p.mute, fontSize: 12, lineHeight: 18 }}>{children}</Mono>
}

export function SolanaChart({
  insights,
  issuer,
  width,
}: {
  insights: Insights | undefined
  issuer: Issuer
  width: number
}) {
  const c = ok(insights?.candles)
  if (!c) return null
  const first = c[0][1]
  const last = c[c.length - 1][4]
  const move = ((last - first) / first) * 100
  return (
    <View className="gap-1">
      <Title>{`${issuer.symbol} on Solana, last 48 hours`}</Title>
      <Candles candles={c} height={120} width={width} />
      <Note>{`Hourly candles from the ${issuer.symbol}/USDC pool: ${usd(first)} to ${usd(last)}, ${pct(move)}. This is what Solana traders actually paid, not the stock quote.`}</Note>
    </View>
  )
}

export function ExchangeCompare({ insights, issuer }: { insights: Insights | undefined; issuer: Issuer }) {
  const e = ok(insights?.exchanges)
  const price = sharePrice(issuer)
  if (!e || !price || !oneTokenIsOneShare(issuer.multiplier)) return null
  const b = e.best
  const diff = ((price - b.price) / b.price) * 100
  const verdict = Math.abs(diff) < 0.1 ? 'level with' : diff < 0 ? 'cheaper than' : 'dearer than'
  return (
    <Card className="gap-1 p-4">
      <Title>Solana vs exchanges</Title>
      <Body>
        <Text className="font-bold">
          Solana is {verdict} {b.venue}
        </Text>
        {Math.abs(diff) < 0.1 ? '' : ` by ${Math.abs(diff).toFixed(2)}%`}: {usd(price)} on {issuer.issuer} vs{' '}
        {usd(b.price)} for {b.pair}.
      </Body>
      <Note>
        {b.venue} is the cheapest of {e.venues} {e.venues === 1 ? 'exchange' : 'exchanges'} with a real order book:{' '}
        {b.spreadPct != null ? `${b.spreadPct.toFixed(2)}% spread, ` : ''}
        {compactUsd(b.depthUsd)} of depth within 2% of the price, {compactUsd(b.volumeUsd)} traded in 24h.
      </Note>
    </Card>
  )
}

export function LiveTape({ insights, symbol }: { insights: Insights | undefined; symbol: string }) {
  const t = ok(insights?.tape)
  if (!t) return null
  const hours = Math.max(1, Math.round(t.spanHours))
  const buyShare = (t.buyUsd / (t.buyUsd + t.sellUsd || 1)) * 100
  return (
    <Card className="gap-1 p-4">
      <Title>{`Live tape · ${symbol}`}</Title>
      <Body>
        Last trade <Text className="font-bold">{timeAgo(t.lastTradeAt)}</Text>. Over the last {hours}h:{' '}
        <Text className="font-bold text-success">{t.buys} buys</Text> ({compactUsd(t.buyUsd)}) vs{' '}
        <Text className="font-bold text-danger">{t.sells} sells</Text> ({compactUsd(t.sellUsd)}).
      </Body>
      <View className="mt-1 h-2 flex-row overflow-hidden rounded-full bg-danger">
        <View className="bg-success" style={{ width: `${buyShare}%` }} />
      </View>
      <Note>
        {buyShare >= 55
          ? 'Dollar flow is leaning to buyers.'
          : buyShare <= 45
            ? 'Dollar flow is leaning to sellers.'
            : 'Dollar flow is balanced between buyers and sellers.'}
      </Note>
    </Card>
  )
}

export function Holders({ insights, symbol }: { insights: Insights | undefined; symbol: string }) {
  const h = ok(insights?.holders)
  const c = ok(insights?.concentration)
  if (!h && !c) return null
  const days = h ? Math.round((h.at - h.baseAt) / 86_400_000) : 0
  return (
    <Card className="gap-1 p-4">
      <Title>{`Holders · ${symbol}`}</Title>
      {h ? (
        <Body>
          <Text className="font-bold">{h.count.toLocaleString('en-US')}</Text> wallets hold it,{' '}
          {h.change === 0
            ? 'unchanged'
            : `${h.change > 0 ? 'up' : 'down'} ${Math.abs(h.change).toLocaleString('en-US')}`}{' '}
          ({pct(h.changePct)}) in {days} days, from {h.baseCount.toLocaleString('en-US')}.
        </Body>
      ) : null}
      {c ? (
        <>
          <Body>
            Top 10 wallets hold <Text className="font-bold">{c.top10Pct.toFixed(1)}%</Text>, the largest alone{' '}
            {c.top1Pct?.toFixed(1)}%.
          </Body>
          <Note>{c.read}</Note>
        </>
      ) : null}
    </Card>
  )
}

export function SmartMoney({ insights, symbol }: { insights: Insights | undefined; symbol: string }) {
  const s = ok(insights?.smartMoney)
  if (!s) return null
  return (
    <Card className="gap-1 p-4">
      <Title>Smart money</Title>
      <Body>
        <Text className="font-bold">
          {s.inProfit} of the top {s.traders}
        </Text>{' '}
        {symbol} traders are in profit, led by {usd(s.biggestPnlUsd, 0)} realized.
      </Body>
      <Note>
        {s.exited} of {s.traders} have sold more tokens than they bought. Combined realized profit:{' '}
        {usd(s.totalPnlUsd, 0)}.
      </Note>
    </Card>
  )
}

export function TokenFacts({ insights, symbol }: { insights: Insights | undefined; symbol: string }) {
  const t = ok(insights?.token)
  if (!t) return null
  return (
    <Card className="gap-1 p-4">
      <Title>{`Token facts · ${symbol}`}</Title>
      <Body>
        {t.verified ? 'Verified token. ' : ''}Freeze authority:{' '}
        <Text className="font-bold">{t.freezeAuthority ? 'issuer' : 'none'}</Text>. Mint authority:{' '}
        <Text className="font-bold">{t.mintAuthority ? 'issuer' : 'none'}</Text>.
      </Body>
      <Note>{t.note}</Note>
      {t.websites.length ? (
        <View className="mt-1 flex-row flex-wrap gap-x-4 gap-y-1">
          {t.websites.map((w) => (
            <Pressable key={w} accessibilityRole="link" onPress={() => void Linking.openURL(w)}>
              <Text className="text-sm text-success">{w.replace(/^https?:\/\//, '')}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
    </Card>
  )
}
