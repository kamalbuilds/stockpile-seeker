import assert from 'node:assert/strict'
import { test } from 'node:test'

import { solscanUrl } from './legs.ts'

const leg = (status, signature = 'SIG') => ({ signature, status })

test('a Solscan link exists only for legs that were bought or are still confirming', () => {
  assert.equal(solscanUrl(leg('confirmed')), 'https://solscan.io/tx/SIG')
  assert.equal(solscanUrl(leg('sent')), 'https://solscan.io/tx/SIG')
  assert.equal(solscanUrl(leg('signed')), 'https://solscan.io/tx/SIG')
  assert.equal(solscanUrl(leg('expired')), null)
  assert.equal(solscanUrl(leg('failed')), null)
  assert.equal(solscanUrl(leg('confirmed', '')), null)
})
