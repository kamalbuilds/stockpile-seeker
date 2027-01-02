import { appConfig } from './app.js'

export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

// Which of these tokens Jupiter prices right now: up to 50 in one call, kept for 30 seconds for every caller.
// Jupiter being busy or down says nothing about a token, so it answers null (not known), never "no route", unless an answer under ten minutes old is there to repeat.
const FRESH_MS = 30_000
const KEEP_MS = 10 * 60_000
const priced = new Map()

export async function jupiterPrices(mints) {
  const now = Date.now()
  const ask = [...new Set(mints)].filter((m) => !(now - (priced.get(m)?.at ?? -Infinity) < FRESH_MS)).slice(0, 50)
  if (ask.length) {
    try {
      const key = process.env.JUPITER_API_KEY
      const r = await fetch(`https://${appConfig().jupiter.host}/price/v3?ids=${ask.join(',')}`, {
        headers: key ? { 'x-api-key': key } : {},
        signal: AbortSignal.timeout(5000),
      })
      const body = r.ok ? await r.json() : null
      if (priced.size > 500) priced.clear()
      if (body) for (const m of ask) priced.set(m, { at: now, value: Number(body[m]?.usdPrice) > 0 })
    } catch {}
  }
  return new Map(mints.map((m) => [m, now - (priced.get(m)?.at ?? -Infinity) < KEEP_MS ? priced.get(m).value : null]))
}

// ---------- installed versions before 0.5.0 ----------
// They leave the issuer, the price impact and the way back to this service, and trade on /swap/v1 themselves. These quotes are theirs, and stop with them on V1_ENDS:
// from that day such a version is told to update before anything here is asked.
const quotes = new Map()

async function v1Quote(input, output, amount) {
  const key = `${input}:${output}:${amount}`
  const hit = quotes.get(key)
  if (hit && hit.until > Date.now()) return hit.value
  let value = { routable: false, priceImpactPct: null, outAmount: null }
  try {
    const r = await fetch(
      `https://api.jup.ag/swap/v1/quote?inputMint=${input}&outputMint=${output}&amount=${amount}&slippageBps=100`,
      { signal: AbortSignal.timeout(5000) },
    )
    const q = r.ok ? await r.json() : null
    if (q?.outAmount && q.outAmount !== '0') {
      const impact = Number(q.priceImpactPct) * 100
      value = { routable: true, priceImpactPct: Number.isFinite(impact) ? impact : null, outAmount: q.outAmount }
    }
    // Busy or down is not "no route": the whole question is answered "try again", and nothing is remembered.
    if (r.status === 429 || r.status >= 500) throw new Error(String(r.status))
  } catch {
    throw Object.assign(new Error('Jupiter is busy right now. Try again in a minute.'), { status: 503 })
  }
  if (quotes.size > 500) quotes.clear()
  quotes.set(key, { value, until: Date.now() + 30_000 })
  return value
}

// A USDC quote into a mint proves Jupiter can route it right now and gives the real price impact at that size.
// outAmount is in raw token units: multiply by the share multiplier to get shares.
export const quote = (mint, micros) => v1Quote(USDC, mint, micros)

// Selling raw token units back to USDC. outAmount is in micro-USDC.
export const sell = (mint, rawAmount) => v1Quote(mint, USDC, rawAmount)
