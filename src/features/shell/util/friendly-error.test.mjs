import assert from 'node:assert/strict'
import test from 'node:test'

import { friendlyError, NO_WALLET, READ_FAILED } from './friendly-error.ts'

const TECH = /exception|java\.|android\.|https?:\/\/|\.vercel\.app|Error:|undefined|\bnull\b|0x[0-9a-f]+/i

test('offline errors become one plain sentence with no host or exception name', () => {
  const raw = [
    'java.net.UnknownHostException: Unable to resolve host "shelf-api-rose.vercel.app": No address associated with hostname',
    'Network request failed',
    'TypeError: fetch failed',
    'Failed to fetch',
    'The request timed out.',
  ]
  for (const r of raw) {
    const out = friendlyError(new Error(r))
    assert.match(out, /connection/i, r)
    assert.doesNotMatch(out, TECH, r)
  }
})

test('server trouble and rate limits read as waiting, never as a status code', () => {
  for (const status of [404, 500, 502, 503]) {
    const out = friendlyError(Object.assign(new Error('Stockpile API ' + status), { status }))
    assert.match(out, /try again/i)
    assert.doesNotMatch(out, /\d{3}|API/, String(status))
  }
  assert.match(friendlyError(Object.assign(new Error('x'), { status: 429 })), /wait|busy/i)
})

test('closing the wallet says nothing was sent', () => {
  for (const r of ['kotlinx.coroutines.CancellationException: Job was cancelled', 'Local association cancelled by user', 'ERROR_ASSOCIATION_CANCELLED']) {
    const out = friendlyError(new Error(r))
    assert.match(out, /closed the wallet/i, r)
    assert.match(out, /nothing was sent/i, r)
  }
})

test('a wallet timeout, a refused transaction and a refused connection become plain sentences with no code', () => {
  const cases = [
    ['java.util.concurrent.TimeoutException: Timed out waiting for response with id=2', 'Your wallet did not answer in time.'],
    ['-1/authorization request failed', 'Your wallet did not allow the connection. Nothing was sent.'],
  ]
  for (const [raw, plain] of cases) assert.equal(friendlyError(new Error(raw)), plain, raw)
  assert.equal(friendlyError(new Error('Solana error #-32002; Decode this error by running `npx @solana/errors decode -- -32002 "Ab12"`'), true), 'The network did not accept this transaction.')
})

test('a failed read of the network never says a transaction was refused', () => {
  const raw = new Error('Solana error #8100002; Decode this error by running `npx @solana/errors decode -- 8100002 "c3RhdHVzQ29kZT00Mjk="`')
  assert.equal(friendlyError(raw), READ_FAILED)
  assert.doesNotMatch(READ_FAILED, /accept|refus|reject/i)
  assert.equal(friendlyError(raw, true), 'The network did not accept this transaction.')
})

test('no wallet installed is named plainly', () => {
  assert.equal(friendlyError(new Error('Found no installed wallet that supports the required Mobile Wallet Adapter features')), NO_WALLET)
})

test('our own plain sentences pass through untouched', () => {
  const s = 'You need 12.00 USDC and have 3.00 USDC.'
  assert.equal(friendlyError(new Error(s)), s)
  assert.equal(friendlyError('Choose your country before you buy.'), 'Choose your country before you buy.')
})

test('anything technical or empty becomes the generic line', () => {
  for (const r of ['TypeError: Cannot read property "x" of undefined', 'RPC error -32002 at https://api.mainnet-beta.solana.com', '', 'Error: 0x1771', 'a'.repeat(400)]) {
    const out = friendlyError(new Error(r))
    assert.equal(out, 'Something went wrong. Try again.', r.slice(0, 40))
  }
  assert.equal(friendlyError(undefined), 'Something went wrong. Try again.')
})
