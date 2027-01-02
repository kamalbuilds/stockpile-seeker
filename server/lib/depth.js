import { appConfig } from './app.js'
import { USDC } from './jupiter.js'

// What buying a token at a size, and selling it straight back, really costs: this service's own look at Jupiter, apart from the phone's.
// One measurement serves everyone for five minutes, so what it costs does not grow with the number of people.
const SIZES = [5_000_000, 25_000_000, 100_000_000]
const KEEP_MS = 5 * 60_000
const CALL_MS = 2_500
// Jupiter needs some address to build for. Nothing built here is ever signed.
const NOBODY = '11111111111111111111111111111111'
const NO_ROUTE = /^(no routes? found|(token )?not tradable)$/i
const kept = new Map()
const running = new Map()
// Until when Jupiter refuses this service. Asking before that only makes everybody wait longer.
let closedUntil = 0

// { out, impact }, 'none' when Jupiter says there is no route, or null when it said nothing about the token.
async function build(input, output, amount) {
  if (Date.now() < closedUntil) return null
  const { host, version } = appConfig().jupiter
  const key = process.env.JUPITER_API_KEY
  try {
    const r = await fetch(
      `https://${host}/swap/v${version}/build?inputMint=${input}&outputMint=${output}&amount=${amount}&taker=${NOBODY}&slippageBps=100&transactionVersion=0&dynamicSwap=false`,
      { headers: key ? { 'x-api-key': key } : {}, redirect: 'error', signal: AbortSignal.timeout(CALL_MS) },
    )
    const wait = Number(r.headers.get('x-ratelimit-reset')) * 1000 - Date.parse(r.headers.get('date') ?? '')
    if (r.status === 429 || r.headers.get('x-ratelimit-remaining') === '0') closedUntil = Date.now() + Math.min(Math.max(wait || 1000, 250), 60_000)
    const b = await r.json().catch(() => null)
    if (r.status === 400 && NO_ROUTE.test(b?.error ?? '')) return 'none'
    const impact = Number(b?.priceImpactPct) * 100
    return r.ok && /^[1-9]\d*$/.test(b?.outAmount ?? '') && Number.isFinite(impact) ? { impact, out: b.outAmount } : null
  } catch {
    return null
  }
}

async function look(mint, size) {
  const buy = await build(USDC, mint, size)
  if (buy === null) return null
  if (buy === 'none') return { routable: false }
  const back = await build(mint, USDC, buy.out)
  if (back === null) return null
  return { impactPct: buy.impact, out: buy.out, roundTripPct: back === 'none' ? null : ((size - Number(back.out)) / size) * 100, routable: true, size }
}

// Measured at the first size that is not under the amount, so a cost is never understated. null means not known right now, never "no route".
export function measure(mint, micros) {
  const size = SIZES.find((s) => s >= micros) ?? micros
  const key = mint + ':' + size
  const hit = kept.get(key)
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.value
  if (!running.has(key))
    running.set(
      key,
      look(mint, size)
        .then((value) => {
          if (kept.size > 500) kept.clear()
          if (value) kept.set(key, { at: Date.now(), value })
          return value
        })
        .finally(() => running.delete(key)),
    )
  return running.get(key)
}
