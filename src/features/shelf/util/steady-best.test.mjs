import assert from 'node:assert/strict'
import { test } from 'node:test'

await import('../../basket/test/harness.mjs')
const { steady, inOrder, SWITCH_PCT } = await import('./steady-best.ts')

const iss = (mint, price, extra = {}) => ({ issuer: mint, symbol: mint, name: mint, mint, pool: 'p', decimals: 8, multiplier: 1, price, premiumPct: 0, liquidityUsd: 1e6, volume24hUsd: 1, routable: true, ...extra })
const page = (best, issuers) => ({ id: 'nvidia', best, issuers })

test('first sight takes the server best', () => {
  const s = steady(null, page('B', [iss('A', 101), iss('B', 100)]))
  assert.equal(s.best, 'B')
})

test('a server best that flips for cents does not move the page', () => {
  const s1 = steady(null, page('A', [iss('A', 100), iss('B', 100.5)]))
  const s2 = steady(s1, page('B', [iss('A', 100.6), iss('B', 100.5)]))
  assert.equal(s2.best, 'A')
  assert.equal(s2, s1)
})

test('a server best cheaper by the margin moves the page', () => {
  const s1 = steady(null, page('A', [iss('A', 100), iss('B', 100.5)]))
  const s2 = steady(s1, page('B', [iss('A', 100), iss('B', 100 * (1 - (SWITCH_PCT + 0.1) / 100))]))
  assert.equal(s2.best, 'B')
})

test('a shown issuer that is no longer buyable is replaced even when the new one is not cheaper', () => {
  const s1 = steady(null, page('A', [iss('A', 100), iss('B', 105)]))
  assert.equal(steady(s1, page('B', [iss('A', 100, { routable: false }), iss('B', 105)])).best, 'B')
  assert.equal(steady(s1, page('B', [iss('B', 105)])).best, 'B')
  assert.equal(steady(s1, page('B', [iss('A', 100, { multiplier: null }), iss('B', 105)])).best, 'B')
})

test('with nothing buyable the page shows none', () => {
  const s1 = steady(null, page('A', [iss('A', 100)]))
  assert.equal(steady(s1, page(null, [iss('A', 100, { routable: false })])).best, null)
})

test('rows keep their order when the server reorders them, new issuers go last, other pages start fresh', () => {
  const s1 = steady(null, page('A', [iss('A', 100), iss('B', 101)]))
  const s2 = steady(s1, page('A', [iss('B', 101), iss('C', 102), iss('A', 100)]))
  assert.deepEqual(inOrder(s2, [iss('B', 101), iss('C', 102), iss('A', 100)]).map((i) => i.mint), ['A', 'B', 'C'])
  assert.deepEqual(steady(s2, { ...page('C', [iss('C', 100), iss('A', 100.2)]), id: 'tesla' }).order, ['C', 'A'])
})
