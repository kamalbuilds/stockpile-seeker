import assert from 'node:assert/strict'
import { test } from 'node:test'

test('the stock mint list holds the catalog tokens and nothing else', async () => {
  const { default: mints } = await import('../api/lists.js')
  const real = globalThis.fetch
  globalThis.fetch = async () => new Response(JSON.stringify({ tokens: [{ platforms: { solana: 'StockMint' }, issuer_details: { name: 'xStocks' } }, { platforms: {} }] }))
  let body
  try {
    await mints({ query: { list: 'mints' }, headers: {} }, { setHeader() {}, status: () => ({ json: (b) => (body = b) }) })
  } finally {
    globalThis.fetch = real
  }
  assert.deepEqual(body, { mints: ['StockMint'] })
})
