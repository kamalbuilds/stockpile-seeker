export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const quotes = new Map()

async function jup(input, output, amount) {
  const key = `${input}:${output}:${amount}`
  const hit = quotes.get(key)
  if (hit && hit.until > Date.now()) return hit.value
  let value = { routable: false, priceImpactPct: null, outAmount: null }
  try {
    const r = await fetch(
      `https://lite-api.jup.ag/swap/v1/quote?inputMint=${input}&outputMint=${output}&amount=${amount}&slippageBps=100`,
      { signal: AbortSignal.timeout(5000) },
    )
    const q = r.ok ? await r.json() : null
    if (q?.outAmount && q.outAmount !== '0') {
      const impact = Number(q.priceImpactPct) * 100
      value = { routable: true, priceImpactPct: Number.isFinite(impact) ? impact : null, outAmount: q.outAmount }
    }
  } catch {}
  if (quotes.size > 500) quotes.clear()
  quotes.set(key, { value, until: Date.now() + 30_000 })
  return value
}

// A USDC quote into a mint proves Jupiter can route it right now and gives the real price impact at that size.
// outAmount is in raw token units: multiply by the share multiplier to get shares.
export const quote = (mint, micros) => jup(USDC, mint, micros)

// Selling raw token units back to USDC. outAmount is in micro-USDC.
export const sell = (mint, rawAmount) => jup(mint, USDC, rawAmount)
