const BASE = 'https://pro-api.coingecko.com/api/v3'
const cache = new Map()

// ponytail: per-instance memory cache, move to a shared KV if traffic grows past one warm lambda
export async function cg(path, ttlMs = 30_000) {
  const hit = cache.get(path)
  if (hit && hit.until > Date.now()) return hit.value
  const res = await fetch(BASE + path, {
    headers: { 'x-cg-pro-api-key': process.env.COINGECKO_API_KEY },
    signal: AbortSignal.timeout(5000), // four sequential calls in getAsset must fit Vercel's 20 s
  })
  if (!res.ok) throw new Error(`CoinGecko ${res.status} on ${path.split('?')[0]}`)
  const value = await res.json()
  cache.set(path, { value, until: Date.now() + ttlMs })
  return value
}

export function send(res, status, body, maxAge = 30) {
  res.setHeader('Cache-Control', `public, s-maxage=${maxAge}, stale-while-revalidate=${maxAge * 4}`)
  res.status(status).json(body)
}

export function handle(fn) {
  return async (req, res) => {
    try {
      await fn(req, res)
    } catch (e) {
      send(res, e.status ?? 502, { error: String(e.message || e) }, 0)
    }
  }
}
