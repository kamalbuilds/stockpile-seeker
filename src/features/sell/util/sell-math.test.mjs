import './mutation.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

// Loaded after mutation.mjs has run, so a mutation applies to it.
const {
  gapLevel,
  hasPendingSale,
  judgeQuote,
  lossPct,
  parseUnits,
  rawForDollars,
  rawForPercent,
  readMint,
  windowSeconds,
} = await import('./sell-math.ts')

// Above 2^53: a Number round trip would change this balance.
const BIG = 9_007_199_254_740_993_123n

test('All is the exact raw balance, never rounded', () => {
  assert.equal(rawForPercent(BIG, 100), BIG)
  assert.equal(rawForPercent(1n, 100), 1n)
})

test('percent sells whole raw units, rounded down, never more than asked', () => {
  assert.equal(rawForPercent(1001n, 50), 500n)
  assert.equal(rawForPercent(1001n, 25), 250n)
  assert.equal(rawForPercent(BIG, 25), 2_251_799_813_685_248_280n)
  assert.ok(rawForPercent(BIG, 50) * 2n <= BIG)
  assert.equal(rawForPercent(3n, 25), 0n)
})

test('percent refuses anything but a whole number from 1 to 100', () => {
  for (const p of [0, -5, 101, 12.5, NaN]) assert.throws(() => rawForPercent(1000n, p), RangeError)
})

test('dollar target rounds up so the target is met', () => {
  assert.equal(rawForDollars(10_000_000n, { inRaw: 3_000_000n, outMicros: 4_000_000n }), 7_500_000n)
  assert.equal(rawForDollars(10n, { inRaw: 3n, outMicros: 4n }), 8n)
  const raw = rawForDollars(1_000_001n, { inRaw: 7n, outMicros: 3n })
  assert.ok(raw !== null && (raw * 3n) / 7n >= 1_000_001n)
  assert.ok(raw !== null && ((raw - 1n) * 3n) / 7n < 1_000_001n)
})

test('dollar target with no usable sample is null', () => {
  assert.equal(rawForDollars(0n, { inRaw: 1n, outMicros: 1n }), null)
  assert.equal(rawForDollars(5n, { inRaw: 0n, outMicros: 1n }), null)
  assert.equal(rawForDollars(5n, { inRaw: 1n, outMicros: 0n }), null)
})

test('loss is measured against the reference value of the shares sold', () => {
  assert.equal(lossPct(100, 2, 190_000_000n), 5)
  assert.equal(lossPct(100, 2, 200_000_000n), 0)
  assert.ok(lossPct(100, 2, 210_000_000n) < 0)
})

test('the warning starts above 2 percent, turns strong above 5, and is never a block', () => {
  assert.equal(gapLevel(lossPct(100, 2, 196_000_000n)), 'ok')
  assert.equal(gapLevel(lossPct(100, 2, 195_999_999n)), 'warn')
  assert.equal(gapLevel(lossPct(100, 2, 190_000_000n)), 'warn')
  assert.equal(gapLevel(lossPct(100, 2, 189_999_999n)), 'strong')
  assert.equal(gapLevel(lossPct(100, 2, 100_000_000n)), 'strong')
  assert.equal(gapLevel(lossPct(100, 2, 250_000_000n)), 'ok')
})

test('no reference is reported as unknown, never as a clean sale', () => {
  assert.equal(gapLevel(null), 'unknown')
})

test('the approval window is counted down with the quickest block rate, rounded down', () => {
  assert.equal(windowSeconds(150), 31)
  assert.equal(windowSeconds(1), 0)
  for (const n of [0, -3, NaN, Infinity]) assert.equal(windowSeconds(n), 0)
})

test('no reference price, no shares, or a nonsense value gives no loss figure, never zero', () => {
  assert.equal(lossPct(null, 2, 1n), null)
  assert.equal(lossPct(100, null, 1n), null)
  assert.equal(lossPct(0, 2, 1n), null)
  assert.equal(lossPct(100, 0, 1n), null)
  assert.equal(lossPct(NaN, 2, 1n), null)
})

const mint = (extensions) => ({ type: 'mint', info: { decimals: 8, extensions } })
const scaled = (state) => [{ extension: 'scaledUiAmountConfig', state }]

test('a mint with no scaled amount extension has multiplier 1', () => {
  assert.deepEqual(readMint(mint([]), 1000), { decimals: 8, multiplier: 1 })
  assert.deepEqual(readMint({ type: 'mint', info: { decimals: 6 } }, 1000), { decimals: 6, multiplier: 1 })
})

test('the multiplier in force is the new one only from its effective time', () => {
  const s = { multiplier: '1.5', newMultiplier: '2', newMultiplierEffectiveTimestamp: 2000 }
  assert.equal(readMint(mint(scaled(s)), 1999).multiplier, 1.5)
  assert.equal(readMint(mint(scaled(s)), 2000).multiplier, 2)
  assert.equal(readMint(mint(scaled(s)), 9999).multiplier, 2)
})

test('a malformed multiplier is null, never 1', () => {
  for (const s of [
    { multiplier: '0', newMultiplier: '2', newMultiplierEffectiveTimestamp: 0 },
    { multiplier: '1', newMultiplier: 'x', newMultiplierEffectiveTimestamp: 0 },
    { multiplier: '1', newMultiplier: '1', newMultiplierEffectiveTimestamp: 'later' },
    {},
  ])
    assert.deepEqual(readMint(mint(scaled(s)), 1000), { decimals: 8, multiplier: null })
})

test('an account that is not a mint is refused', () => {
  assert.equal(readMint(null, 0), null)
  assert.equal(readMint({ type: 'account', info: { decimals: 6 } }, 0), null)
  assert.equal(readMint({ type: 'mint', info: { decimals: 'six' } }, 0), null)
  assert.equal(readMint({ type: 'mint', info: { decimals: 1.5 } }, 0), null)
})

test('only Jupiter saying there is no route reads as no route', () => {
  assert.equal(judgeQuote(200, { outAmount: '123' }), 'ok')
  assert.equal(judgeQuote(200, { outAmount: '0' }), 'no-route')
  assert.equal(judgeQuote(200, {}), 'no-route')
  assert.equal(judgeQuote(400, { errorCode: 'NO_ROUTES_FOUND' }), 'no-route')
  assert.equal(judgeQuote(400, { errorCode: 'TOKEN_NOT_TRADABLE' }), 'no-route')
  assert.equal(judgeQuote(400, { error: 'Query parameter inputMint cannot be parsed' }), 'refused')
  assert.equal(judgeQuote(429, null), 'busy')
  assert.equal(judgeQuote(503, null), 'unavailable')
  assert.equal(judgeQuote(0, null), 'unavailable')
})

test('units must be a strictly positive whole number string', () => {
  assert.equal(parseUnits('123'), 123n)
  for (const v of ['0', '-1', '1.5', '', 'abc', 5, null, undefined]) assert.equal(parseUnits(v), null)
})

test('a sale in flight is found by mint, a finished one is not', () => {
  const o = (mint, status) => ({ legs: [{ mint, status }] })
  assert.equal(hasPendingSale([o('A', 'signed')], 'A'), true)
  assert.equal(hasPendingSale([o('A', 'sent')], 'A'), true)
  assert.equal(hasPendingSale([o('A', 'confirmed'), o('A', 'failed'), o('A', 'expired')], 'A'), false)
  assert.equal(hasPendingSale([o('B', 'sent')], 'A'), false)
  assert.equal(hasPendingSale([], 'A'), false)
})

test('a sale in flight locks only the wallet that made it', () => {
  const o = (owner, mint, status) => ({ owner, legs: [{ mint, status }] })
  assert.equal(hasPendingSale([o('w1', 'A', 'sent')], 'A', 'w1'), true)
  assert.equal(hasPendingSale([o('w1', 'A', 'sent')], 'A', 'w2'), false)
})
