import assert from 'node:assert/strict'
import { test } from 'node:test'

import { rawUiAmount, sharePremium, sharePrice, sharesFromRaw, validMultiplier } from './shares.ts'

test('NFLXx 10x: raw balance becomes 10x shares, applied once', () => {
  const raw = rawUiAmount('1500000', 6)
  assert.equal(raw, 1.5)
  assert.equal(sharesFromRaw(raw, 10), 15)
})

test('token with no extension: multiplier 1 leaves quantity alone', () => {
  assert.equal(sharesFromRaw(rawUiAmount('2500000', 6), 1), 2.5)
})

test('null or invalid multiplier hides the quantity, never falls back to 1', () => {
  for (const m of [null, undefined, 0, -1, NaN, Infinity]) assert.equal(sharesFromRaw(1.5, m), null)
  assert.equal(validMultiplier(null), null)
})

test('price and premium are withheld when the multiplier is null', () => {
  const known = { multiplier: 10, premiumPct: 0.25, price: 64.63 }
  assert.equal(sharePrice(known), 64.63)
  assert.equal(sharePremium(known), 0.25)
  const unread = { ...known, multiplier: null }
  assert.equal(sharePrice(unread), null)
  assert.equal(sharePremium(unread), null)
  assert.equal(sharePremium({ ...known, premiumPct: null }), null)
})

test('an exchange is compared only while one token is one share', async () => {
  const { oneTokenIsOneShare } = await import('./shares.ts')
  assert.deepEqual([1, 1.0004, 1.0261, 1.0421, 10, null].map(oneTokenIsOneShare), [true, true, false, false, false, false])
  const card = (await import('node:fs')).readFileSync(new URL('../ui/insights.tsx', import.meta.url), 'utf8')
  assert.match(card, /!oneTokenIsOneShare\(issuer\.multiplier\)\) return null/)
})
