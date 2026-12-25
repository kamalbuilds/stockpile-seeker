import assert from 'node:assert/strict'
import { test } from 'node:test'

await import('../test/harness.mjs')
const { solscanUrl } = await import('./legs.ts')

const leg = (status, signature = 'SIG', seen) => ({ signature, status, seen })

test('a Solscan link exists only for legs a node has reported', () => {
  assert.equal(solscanUrl(leg('confirmed')), 'https://solscan.io/tx/SIG')
  assert.equal(solscanUrl(leg('sent', 'SIG', true)), 'https://solscan.io/tx/SIG')
  assert.equal(solscanUrl(leg('signed', 'SIG', true)), 'https://solscan.io/tx/SIG')
  assert.equal(solscanUrl(leg('expired')), null)
  assert.equal(solscanUrl(leg('failed')), null)
  assert.equal(solscanUrl(leg('confirmed', '')), null)
})

test('a sent or signed leg never seen on chain has no link', () => {
  assert.equal(solscanUrl(leg('sent')), null)
  assert.equal(solscanUrl(leg('signed')), null)
  assert.equal(solscanUrl(leg('sent', 'SIG', false)), null)
})
