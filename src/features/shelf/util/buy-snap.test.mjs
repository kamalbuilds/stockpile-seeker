import assert from 'node:assert/strict'
import { test } from 'node:test'

import { pinned } from './buy-snap.ts'

const issuer = (mint, decimals) => ({ mint, decimals, multiplier: 1, symbol: 'NVDA', issuer: mint })
const snap = (mint, decimals) => ({ asset: { id: 'nvda' }, issuer: issuer(mint, decimals) })
const quotedFor = snap('xstocks-8', 8)
const flipped = snap('backpack-6', 6)

for (const s of ['quoting', 'quoted', 'signing', 'confirming']) {
  test('pinned: while ' + s + ' the screen keeps the issuer the quote was made for after the shelf flips to another', () => {
    assert.equal(pinned({ s, snap: quotedFor }, flipped), quotedFor)
  })
}

for (const s of ['idle', 'error', 'done']) {
  test('pinned: while ' + s + ' the screen follows the live shelf', () => {
    assert.equal(pinned({ s }, flipped), flipped)
  })
}
