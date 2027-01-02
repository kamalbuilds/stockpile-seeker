import { View } from 'react-native'

import { Notice } from '@/features/basket/ui/buttons'
import { solText } from '@/features/basket/ui/fees'
import { atLeastText } from '@/features/basket/ui/legs'
import { usdc } from '@/features/basket/ui/money'
import { displayName } from '@/features/basket/ui/names'
import { Label, Leader, Receipt, Rule } from '@/features/basket/ui/paper'
import { tokenChange, tokenChangeNotice } from '@/features/basket/ui/retry-words'
import type { QuotedRetry } from '@/features/basket/util/buy-basket'
import { NOT_SOLD_TO } from '@/features/basket/util/issuer-docs'

const lamportsUsd = (lamports: number, solUsdMicros: number) => (lamports * solUsdMicros) / 1e9

// Why this review cannot be approved: the wallet holds less than the retry takes.
export function shortOf(q: QuotedRetry): string | null {
  if (q.balances.usdcMicros < q.budgetMicros) return `You have ${usdc(q.balances.usdcMicros)} USDC and this retry needs ${usdc(q.budgetMicros)}. Add USDC to your wallet and review again.`
  if (q.balances.lamports < q.cost.totalLamports)
    return `You have ${(q.balances.lamports / 1e9).toFixed(5)} SOL and the fees and rent need ${(q.cost.totalLamports / 1e9).toFixed(5)}. Add SOL to your wallet and review again.`
  return null
}

// The retry exactly as retryLegs will hold it: every number here comes from the one quote the approval is given.
export function RetryReview({ quote, note }: { quote: QuotedRetry; note?: string }) {
  const c = quote.cost
  const short = shortOf(quote)
  const changed = tokenChangeNotice(quote.legs, (l) => displayName(l.assetId, l.name))
  return (
    <View style={{ gap: 10 }}>
      <Receipt torn={false}>
        <Label>Retry, as it stands now</Label>
        {quote.legs.map((l) => (
          <Leader
            key={l.assetId}
            label={displayName(l.assetId, l.name)}
            sub={[atLeastText(l.minShares), 'price impact ' + l.priceImpactPct.toFixed(2) + '%', 'fee ' + solText(l.feeLamports), l.newAccounts ? 'rent ' + solText(l.rentLamports) : null, tokenChange(l)].filter(Boolean).join('. ')}
            value={usdc(l.micros)}
          />
        ))}
        {quote.dropped.length > 0 ? <Rule /> : null}
        {quote.dropped.map((d) => (
          <Leader key={d.assetId} label={displayName(d.assetId, d.name)} sub={d.reason} tone="warn" value="not retried" />
        ))}
        <Rule dashed={false} />
        <Leader strong label="Retry" value={usdc(quote.budgetMicros)} />
        <Leader label="Network fees" sub={solText(c.feeLamports)} value={usdc(lamportsUsd(c.feeLamports, c.solUsdMicros))} />
        <Leader
          label="Account rent"
          sub={`${solText(c.rentLamports)}, ${c.newAccounts ? `a one-time network cost to open ${c.newAccounts} new stock account${c.newAccounts > 1 ? 's' : ''} in your wallet. Stockpile does not return it` : 'no new accounts needed'}`}
          value={usdc(lamportsUsd(c.rentLamports, c.solUsdMicros))}
        />
        <Leader strong label="Cost to retry" sub={c.pctOfBasket.toFixed(1) + '% of the retry, paid in SOL'} value={usdc(c.totalMicros)} />
      </Receipt>
      <Notice title="A tokenized stock follows a company's share price. Its value can fall, and it may not carry voting rights." tone="ink">
        {NOT_SOLD_TO}
      </Notice>
      {changed ? <Notice title={changed.title} tone="warn">{changed.body}</Notice> : null}
      {note ? <Notice title={note} tone="ink" /> : null}
      {quote.dropped.length > 0 ? <Notice title="Some legs are left out" tone="warn">Nothing was substituted for them. They can be retried later.</Notice> : null}
      {short ? <Notice title="Not enough in your wallet" tone="bad">{short}</Notice> : null}
      {quote.approvals > 1 ? <Notice title={`Your wallet will ask ${quote.approvals} times`} tone="ink">{`It takes ${quote.maxPerRequest} transaction${quote.maxPerRequest > 1 ? 's' : ''} per approval. Approve each one.`}</Notice> : null}
      {quote.mode === 'signAndSend' ? <Notice title="Your wallet sends for you" tone="ink">It signs and sends each purchase in one step, then we confirm it on Solana.</Notice> : null}
    </View>
  )
}
