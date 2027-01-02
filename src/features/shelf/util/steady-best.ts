import type { Asset, Issuer } from '@/features/shelf/data-access/shelf-api'
import { sharePrice } from '@/features/shelf/util/shares'

// A weekly buy is a few dollars, so another issuer must undercut the shown one by this much before the page moves: a smaller gap is cents, not worth rows that shift under a tap.
export const SWITCH_PCT = 1

export type Steady = { id: string; best: string | null; order: string[] }

type Page = Pick<Asset, 'id' | 'issuers' | 'best'>

const buyable = (i: Issuer | undefined): i is Issuer => !!i && !!i.routable && i.buy !== false && sharePrice(i) != null

// The issuer the whole page shows and the row order it keeps. The server's best may flip on every 30 s refresh; this changes only when the shown issuer cannot be bought any more, or the server's best is cheaper by SWITCH_PCT. Returns prev itself when nothing moved.
export function steady(prev: Steady | null, a: Page): Steady {
  const kept = prev?.id === a.id ? prev : null
  const shown = a.issuers.find((i) => i.mint === kept?.best)
  const server = a.issuers.find((i) => i.mint === a.best)
  let best: string | null = server?.mint ?? null
  if (buyable(shown)) {
    const gap = buyable(server) ? 1 - sharePrice(server)! / sharePrice(shown)! : 0
    if (gap * 100 < SWITCH_PCT) best = shown.mint
  }
  const had = (kept?.order ?? []).filter((m) => a.issuers.some((i) => i.mint === m))
  const order = [...had, ...a.issuers.map((i) => i.mint).filter((m) => !had.includes(m))]
  return kept && kept.best === best && kept.order.length === order.length && kept.order.every((m, n) => m === order[n]) ? kept : { best, id: a.id, order }
}

export const inOrder = (s: Steady, issuers: Issuer[]): Issuer[] => s.order.map((m) => issuers.find((i) => i.mint === m)!)
