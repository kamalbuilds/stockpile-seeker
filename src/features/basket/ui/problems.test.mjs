import assert from 'node:assert/strict'
import { test } from 'node:test'

import { buyProblem } from './problems.ts'
import { NetworkBehind, NotEnough } from '../util/verify-swap.ts'

test('a node that is behind says nothing was bought and offers another try', () => {
  const p = buyProblem(new NetworkBehind(), 'Not bought')
  assert.equal(p.next, 'again')
  assert.match(p.title, /behind/i)
  assert.match(p.text, /nothing was bought/i)
})

test('not enough of a coin keeps both numbers and names what is short', () => {
  const sol = buyProblem(new NotEnough('Not enough SOL: this needs 0.02 SOL and your wallet holds 0.01 SOL.'), 'Not bought')
  assert.equal(sol.title, 'Not enough SOL')
  assert.match(sol.text, /needs 0\.02 SOL/)
  assert.match(sol.text, /holds 0\.01 SOL/)
  assert.equal(sol.next, 'none')
  const fee = buyProblem(new NotEnough('Not enough SOL for the network fee: this needs 0.00005 SOL and your wallet holds 0 SOL.'), 'Not bought')
  assert.equal(fee.title, 'Not enough SOL for the network fee')
  const usdc = buyProblem(new Error('You need $5.00 USDC and have $1.00.'), 'Not started')
  assert.equal(usdc.title, 'Not enough USDC')
  assert.equal(usdc.text, 'You need $5.00 USDC and have $1.00.')
  const gas = buyProblem(new Error('You need 0.01000 SOL for network fees and account rent and have 0.00100.'), 'Not started')
  assert.equal(gas.title, 'Not enough SOL for fees')
})

test('an out of date quote is renewed, not reported', () => {
  assert.equal(buyProblem(new Error('This quote is out of date. Get a new one.'), 'Not bought').next, 'requote')
})

test('a declined first approval says nothing was bought', () => {
  const p = buyProblem(new Error('Nothing was signed in your wallet.'), 'Not started')
  assert.equal(p.title, 'Nothing was bought')
  assert.equal(p.next, 'none')
})

test('anything else keeps the caller title and a plain sentence', () => {
  const p = buyProblem(new Error('Jupiter has no route for this token right now'), 'Not bought')
  assert.deepEqual(p, { next: 'none', text: null, title: 'Not bought' })
})
