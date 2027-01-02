import { heard } from '@/features/basket/util/buy-gate'
import { APP_VERSION } from '@/features/shelf/util/version'

export const SHELF_API_URL = 'https://shelf-api-rose.vercel.app'

export interface Issuer {
  issuer: string
  symbol: string
  name: string
  mint: string
  pool: string | null
  decimals: number | null
  multiplier: number | null
  price: number | null
  premiumPct: number | null
  liquidityUsd: number
  volume24hUsd: number
  routable?: boolean
  priceImpactPct?: number | null
  // False when this issuer may not be bought from where the request came (server/lib/countries.js).
  buy?: boolean
}

export interface Asset {
  buyRefusal?: 'blocked' | 'unknown' | null
  id: string
  name: string
  symbol: string
  type: 'stock' | 'etf' | 'commodity'
  image: string | null
  brands: string[]
  reference: { price: number | null; change24hPct: number | null; change7dPct: number | null; updatedAt: string | null }
  session: 'OPEN' | 'CLOSED' | null
  close: { at: number; price: number; movePct: number | null } | null
  issuers: Issuer[]
  best: string | null
  minLiquidityUsd: number
  chart: [number, number][]
  issuerCountAllChains: number
  // The independent SOL price the SOL amount of a buy is checked against.
  solReference?: { price: number; source: string; at: string } | null
  // The service's own clock when it answered (its Date header), in milliseconds.
  servedAt?: number
  // performance.now() when the answer arrived: a clock the phone's date setting cannot move, so the age of the price is counted from it.
  heardAt?: number
  // Date.now() at the same moment: the clock above can stop while the phone sleeps, so the larger of the two ages counts.
  heardWall?: number
}

export type Part<T> = { ok: true; data: T } | { ok: false; error: string }

export interface Insights {
  pool: string | null
  holders: Part<{
    count: number
    baseCount: number
    baseAt: number
    change: number
    changePct: number
    at: number
    series: number[]
  }>
  concentration: Part<{
    top10Pct: number
    top1Pct: number | null
    top: { rank: number; address: string; label: string | null; pct: number }[]
    read: string
  }>
  tape: Part<{
    trades: number
    buys: number
    sells: number
    buyUsd: number
    sellUsd: number
    spanHours: number
    lastTradeAt: number
    last: { at: number; kind: 'buy' | 'sell'; usd: number; price: number }[]
  }>
  candles: Part<[number, number, number, number, number, number][]>
  exchanges: Part<{
    venues: number
    best: { venue: string; pair: string; price: number; spreadPct: number | null; depthUsd: number; volumeUsd: number }
  }>
  smartMoney: Part<{ traders: number; inProfit: number; exited: number; biggestPnlUsd: number; totalPnlUsd: number }>
  token: Part<{
    name: string
    freezeAuthority: string | null
    mintAuthority: string | null
    websites: string[]
    twitter: string | null
    verified: boolean
    score: number | null
    note: string
  }>
  fx: Part<{ cur: string; rate: number }>
}

export interface WalletHolding {
  mint: string
  symbol: string
  decimals: number
  assetId: string
  company: string
  issuer: string | null
  multiplier: number | null
  price: number | null
  avgBuyUsd: number | null
  boughtQty: number | null
  soldQty: number | null
  realizedPnlUsd: number
  unrealizedPnlUsd: number | null
}

export interface WalletPnl {
  address: string
  holdings: WalletHolding[]
  realizedPnlUsd: number
  unrealizedPnlUsd: number
}

export interface DiscoverAsset {
  id: string
  name: string
  symbol: string
  type: string
  image: string | null
  price: number
  change24hPct: number | null
  volumeUsd: number
  brands: string[]
}

export interface BasketLeg {
  id: string
  name: string | null
  symbol: string | null
  image: string | null
  issuer: string | null
  mint: string | null
  decimals: number | null
  multiplier: number | null
  price: number | null
  // The independent price per share the swap is checked against. Missing means the price cannot be checked and the buy is refused.
  reference?: number | null
  referenceSource?: string | null
  // When the reference price was last updated, an ISO time.
  referenceAt?: string | null
  // Further tokens of this company that may be bought here, tried when the first one fails a check in the app.
  others?: Pick<BasketLeg, 'issuer' | 'symbol' | 'mint' | 'decimals' | 'multiplier' | 'price' | 'priceImpactPct' | 'roundTripPct'>[]
  micros: number
  buyable: boolean
  priceImpactPct: number | null
  roundTripPct?: number | null
  reason: string | null
}

export interface BasketQuote {
  legs: BasketLeg[]
  index?: BasketLeg | null
  // The independent SOL price, to show fees in dollars.
  solReference?: { price: number; source: string; at: string } | null
  // The service's own clock when it answered (its Date header), in milliseconds. The phone clock is never used to judge how old a price is.
  servedAt?: number
}

export interface Company {
  id: string
  name: string
  symbol: string
  type: string
  onSolana: boolean
  issuers: string[]
  brands: string[]
  matchedOn?: string
}

export interface Product {
  name: string | null
  brand: string | null
  owner: string | null
  image: string | null
  source: string
}

export interface Lookup {
  code: string
  product: Product | null
  company: Company | null
}

// No call to our own service waits longer than this.
const API_TIMEOUT_MS = 10_000

async function get<T>(path: string): Promise<T> {
  const res = await fetch(SHELF_API_URL + path, { signal: AbortSignal.timeout(API_TIMEOUT_MS) }).catch(() => {
    throw new Error('The Stockpile service did not answer in time. Try again.')
  })
  const body = await res.json().catch(() => null)
  // A country refusal, whichever call hears it, changes every screen at once.
  const refusal = heard(/[?&]country=([A-Z]{2})/.exec(path)?.[1] ?? null, res.status, body)
  if (refusal?.state === 'refused') throw new Error(refusal.reason)
  if (!res.ok) throw Object.assign(new Error(body?.error || 'The Stockpile service did not answer'), { status: res.status })
  const servedAt = Date.parse(res.headers.get('date') ?? '')
  return (body && Number.isFinite(servedAt) ? { ...body, servedAt, heardAt: performance.now(), heardWall: Date.now() } : body) as T
}

// The country chosen in the app goes with every buying question, so the service applies the stricter of it and the request's own.
const chosen = (country: string | null | undefined) => (country ? `&country=${country}` : '')

export const shelfApi = {
  asset: (id: string, country?: string | null) => get<Asset>(`/api/asset?id=${encodeURIComponent(id)}${chosen(country)}&app=${APP_VERSION}`),
  lookup: (code: string) => get<Lookup>(`/api/lookup?code=${encodeURIComponent(code)}`),
  search: (q: string) => get<{ results: Company[] }>(`/api/search?q=${encodeURIComponent(q)}`),
  catalog: () => get<{ companies: Company[] }>('/api/catalog'),
  insights: (id: string, mint: string, pool: string | null, cur: string | null) =>
    get<Insights>(
      `/api/insights?id=${encodeURIComponent(id)}&mint=${mint}${pool ? `&pool=${pool}` : ''}${cur ? `&cur=${cur.toLowerCase()}` : ''}`,
    ),
  wallet: (address: string, held: string[]) => get<WalletPnl>(`/api/wallet?address=${address}&held=${held.join(',')}`),
  discover: () => get<{ assets: DiscoverAsset[] }>('/api/discover'),
  mints: () => get<{ mints: string[] }>('/api/mints'),
  basket: (ids: string[], micros: number[], index?: number, country?: string | null) =>
    get<BasketQuote>(`/api/basket?ids=${ids.join(',')}&micros=${micros.join(',')}${index ? `&index=${index}` : ''}${chosen(country)}&app=${APP_VERSION}`),
  prices: (ids: string[]) => get<{ prices: Record<string, number | null> }>(`/api/prices?ids=${ids.join(',')}`),
}
