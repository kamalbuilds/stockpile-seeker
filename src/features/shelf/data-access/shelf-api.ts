export const SHELF_API_URL = 'https://shelf-api-rose.vercel.app'

export interface Issuer {
  issuer: string
  symbol: string
  name: string
  mint: string
  decimals: number | null
  price: number | null
  premiumPct: number | null
  liquidityUsd: number
  volume24hUsd: number
  routable?: boolean
  priceImpactPct?: number | null
}

export interface Asset {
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

async function get<T>(path: string): Promise<T> {
  const res = await fetch(SHELF_API_URL + path)
  const body = await res.json().catch(() => null)
  if (!res.ok) throw new Error(body?.error || `Stockpile API ${res.status}`)
  return body as T
}

export const shelfApi = {
  asset: (id: string) => get<Asset>(`/api/asset?id=${encodeURIComponent(id)}`),
  lookup: (code: string) => get<Lookup>(`/api/lookup?code=${encodeURIComponent(code)}`),
  search: (q: string) => get<{ results: Company[] }>(`/api/search?q=${encodeURIComponent(q)}`),
  catalog: () => get<{ companies: Company[] }>('/api/catalog'),
  prices: (ids: string[]) => get<{ prices: Record<string, number | null> }>(`/api/prices?ids=${ids.join(',')}`),
}
