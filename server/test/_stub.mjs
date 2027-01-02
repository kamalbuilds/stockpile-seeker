import { USDC } from '../lib/jupiter.js'

// Test helper: replaces global fetch with route handlers. An unmatched URL answers 404, so a stray call shows up as a failing assertion.
export function stubFetch(routes) {
  const real = globalThis.fetch
  const calls = []
  globalThis.fetch = async (url, init) => {
    url = String(url)
    calls.push({ url, init })
    for (const [re, fn] of routes) {
      const m = re.exec(url)
      if (!m) continue
      const out = await fn(m, init, url)
      const failed = out && typeof out.status === 'number' && 'body' in out
      return new Response(JSON.stringify(failed ? out.body : out), { status: failed ? out.status : 200 })
    }
    return new Response('{}', { status: 404 })
  }
  return { calls, restore: () => (globalThis.fetch = real) }
}

// jsonParsed shape of getMultipleAccounts for a Token-2022 mint, with or without scaledUiAmountConfig.
export const mint = (decimals, scaled) => ({
  data: {
    parsed: {
      type: 'mint',
      info: { decimals, extensions: scaled ? [{ extension: 'transferHook' }, { extension: 'scaledUiAmountConfig', state: scaled }] : [] },
    },
  },
})

export const rpc = (accounts) => (_m, init) => ({
  result: { value: JSON.parse(init.body).params[0].map((k) => accounts[k] ?? null) },
})

// Buy quotes are keyed by 'mint:amount' or 'mint'. Sell quotes (mint to USDC) are keyed 'sell:mint:amount' or 'sell:mint'.
export const jupiter = (quotes) => (m) => {
  const key = m[2] === USDC ? 'sell:' + m[1] : m[2]
  const q = quotes[key + ':' + m[3]] ?? quotes[key]
  return q ? { outAmount: q.out, priceImpactPct: q.impact, routePlan: [] } : { status: 400, body: { error: 'COULD_NOT_FIND_ANY_ROUTE' } }
}

export const RPC = /api\.mainnet-beta\.solana\.com|SOLANA_RPC/
export const JUP = /\/\/api\.jup\.ag\/swap\/v1\/quote\?inputMint=(\w+)&outputMint=(\w+)&amount=(\d+)/

// Jupiter's price answer: every mint asked for is priced, except the ones named in none.
export const PRICES = /\/\/api\.jup\.ag\/price\/v3\?ids=([\w,]+)/
export const jupiterPrice = (none = []) => (m) => Object.fromEntries(m[1].split(',').filter((x) => !none.includes(x)).map((x) => [x, { usdPrice: 1 }]))

// Jupiter V2 as the service measures with it. Keys as in jupiter(): 'mint:amount', 'mint', 'sell:mint:amount' or 'sell:mint'. A number is an HTTP status.
export const BUILD = /\/\/api\.jup\.ag\/swap\/v2\/build\?inputMint=(\w+)&outputMint=(\w+)&amount=(\d+)/
export const builds = (quotes) => (m) => {
  const key = m[2] === USDC ? 'sell:' + m[1] : m[2]
  const q = quotes[key + ':' + m[3]] ?? quotes[key]
  if (typeof q === 'number') return { status: q, body: {} }
  return q ? { outAmount: q.out, priceImpactPct: q.impact ?? '0.0001' } : { status: 400, body: { error: 'No routes found' } }
}
