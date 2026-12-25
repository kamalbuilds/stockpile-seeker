import assert from 'node:assert/strict'
import test from 'node:test'

import { sentences } from './sentences.ts'

test('every sentence ends with exactly one full stop, however the parts arrive', () => {
  assert.equal(sentences(['Not enough USDC: this needs 1 USDC and your wallet holds 0 USDC.', 'This swap would fail on chain right now, so it was stopped before signing']), 'Not enough USDC: this needs 1 USDC and your wallet holds 0 USDC. This swap would fail on chain right now, so it was stopped before signing.')
  assert.equal(sentences(['A..', null, '', false, ' B ', 'C?']), 'A. B. C?')
  assert.equal(sentences([]), '')
})
