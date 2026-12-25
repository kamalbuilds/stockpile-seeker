import assert from 'node:assert/strict'
import { test } from 'node:test'

await import('../test/harness.mjs')
const { buyProblem, legWords } = await import('./problems.ts')
const { NetworkBehind, NotEnough, SimulationFailed } = await import('../util/verify-swap.ts')

test('a node that is behind says nothing was bought and offers another try', () => {
  const p = buyProblem(new NetworkBehind(), 'Not bought')
  assert.equal(p.next, 'again')
  assert.match(p.title, /behind/i)
  assert.match(p.text, /nothing was bought/i)
})

test('a swap that would fail at this quote says nothing was bought and offers another try', () => {
  const p = buyProblem(new SimulationFailed('x'), 'Not bought')
  assert.equal(p.next, 'again')
  assert.match(p.text, /nothing was bought/)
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

test('an old review, a fee rise or a price refusal of a retry is renewed, not reported', () => {
  for (const m of [
    'This review is out of date. Review the retry again.',
    'Network fees and account rent are now higher than the retry you reviewed. Review it again.',
    'No leg could be bought right now: The price moved since you looked. Get a new quote. Review the retry again.',
    'The price moved since you looked. Get a new quote.',
  ])
    assert.equal(buyProblem(new Error(m), 'Retry did not start').next, 'requote', m)
})

test('declining the rest of a part-bought basket says nothing more was bought', () => {
  const e = new Error('Nothing was signed in your wallet.')
  assert.equal(buyProblem(e, 'x', true).title, 'Nothing more was bought')
  assert.match(buyProblem(e, 'x', true).text, /nothing more was bought/)
  assert.equal(buyProblem(e, 'x', false).title, 'Nothing was bought')
})

test('an approval that ran out: sign-only says nothing was sent, sign-and-send says check the wallet', () => {
  const signOnly = buyProblem(new Error('The approval time ran out before your wallet answered. Nothing was sent.'), 'x')
  assert.equal(signOnly.title, 'Nothing was sent')
  assert.match(signOnly.text, /Nothing was sent/)
  const sends = buyProblem(new Error('The approval time ran out before your wallet answered. Check your wallet before buying again.'), 'x')
  assert.equal(sends.title, 'Check your wallet')
  assert.match(sends.text, /Check your wallet before buying again/)
  assert.doesNotMatch(sends.text, /Nothing was sent/)
  const leg = legWords('Your wallet stopped before confirming: The approval time ran out before your wallet answered.')
  assert.match(leg, /Check your wallet before buying again/)
  assert.equal(legWords('Jupiter has no route'), 'Jupiter has no route')
})

test('an old saved leg error that is raw text never reaches the screen', () => {
  assert.equal(legWords('TimeoutException: java.net.SocketTimeoutException at https://quote-api.jup.ag/v6/swap'), 'Your wallet did not answer in time.')
  assert.equal(legWords('SendTransactionError: custom program error: 0x1771'), 'Something went wrong. Try again.')
})

test('anything else keeps the caller title and a plain sentence', () => {
  const p = buyProblem(new Error('Jupiter has no route for this token right now'), 'Not bought')
  assert.deepEqual(p, { next: 'none', text: null, title: 'Not bought' })
})

test('a purchase the chain rejected shows the saved sentence, fee included, and old technical text stays generic', () => {
  const saved = 'The network rejected this purchase. No stock was bought, only the network fee was paid.'
  assert.equal(legWords(saved), saved)
  assert.notEqual(legWords('{"InstructionError":[2,{"Custom":6001}]}'), '{"InstructionError":[2,{"Custom":6001}]}')
  assert.doesNotMatch(legWords('{"InstructionError":[2,{"Custom":6001}]}'), /InstructionError/)
})
