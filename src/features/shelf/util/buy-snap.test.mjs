import assert from 'node:assert/strict'
import { test } from 'node:test'

import { afterFail, afterWalletChange, boughtOf, landed, lastConfirmed, pinned } from './buy-snap.ts'

const issuer = (mint, decimals) => ({ mint, decimals, multiplier: 1, symbol: 'NVDA', issuer: mint })
const snap = (mint, decimals) => ({ asset: { id: 'nvda' }, issuer: issuer(mint, decimals) })
const quotedFor = snap('xstocks-8', 8)
const flipped = snap('backpack-6', 6)

for (const s of ['quoting', 'quoted', 'signing', 'confirming']) {
  test('pinned: while ' + s + ' the screen keeps the issuer the quote was made for after the shelf flips to another', () => {
    assert.equal(pinned({ s, snap: quotedFor }, flipped, flipped), quotedFor)
  })
  test('pinned: while ' + s + ' the screen keeps the issuer the quote was made for when the refresh leaves no best issuer', () => {
    assert.equal(pinned({ s, snap: quotedFor }, null, quotedFor), quotedFor)
  })
}

for (const s of ['idle', 'error', 'done']) {
  test('pinned: while ' + s + ' the screen follows the live shelf', () => {
    assert.equal(pinned({ s }, flipped, quotedFor), flipped)
  })
}

for (const s of ['error', 'done']) {
  test('pinned: a result (' + s + ') stays on screen with the last known issuer when no best issuer is left', () => {
    assert.equal(pinned({ s }, null, quotedFor), quotedFor)
  })
}

test('pinned: an idle screen with no best issuer shows no buy controls', () => {
  assert.equal(pinned({ s: 'idle' }, null, quotedFor), null)
})

const quoting = { s: 'quoting', snap: quotedFor }
const quoted = { s: 'quoted', q: {}, snap: quotedFor }
const failed = { s: 'error', title: 'Not bought', message: 'x', again: false }

test('landed: a quote for the connected wallet lands on the request that asked for it', () => {
  assert.equal(landed(quoting, 'A', 'A', quoted), quoted)
})
test('landed: a quote that arrives after the wallet changed is dropped', () => {
  assert.equal(landed(quoting, 'A', 'B', quoted), quoting)
})
test('landed: an answer to an older request does not land on the newer one', () => {
  assert.equal(landed(quoting, 'A', 'A', quoted, 1, 2), quoting)
  assert.equal(landed(quoting, 'A', 'A', quoted, 2, 2), quoted)
})
test('afterWalletChange: the first connect keeps the review under way, a switch or a disconnect drops it', () => {
  assert.equal(afterWalletChange(quoting, undefined), quoting)
  assert.deepEqual(afterWalletChange(quoting, 'A'), { s: 'idle' })
})
test('afterWalletChange: a message or a quote made for no wallet or another wallet is dropped, a purchase under way is kept', () => {
  for (const from of [undefined, 'A']) {
    assert.deepEqual(afterWalletChange(quoted, from), { s: 'idle' })
    assert.deepEqual(afterWalletChange(failed, from), { s: 'idle' })
  }
  const signing = { s: 'signing', q: {}, snap: quotedFor }
  assert.equal(afterWalletChange(signing, 'A'), signing)
})
test('landed: a quote that arrives after the screen left quoting is dropped', () => {
  assert.deepEqual(landed({ s: 'idle' }, 'A', 'A', quoted), { s: 'idle' })
  assert.equal(landed(quoted, 'A', 'A', failed), quoted)
})

const BUSY = new Error('A purchase is already running.')
for (const st of [quoting, { s: 'signing', q: {}, snap: quotedFor }, { s: 'confirming', snap: quotedFor }]) {
  test('afterFail: a second tap is not shown as Not bought over a purchase that is ' + st.s, () => {
    assert.equal(afterFail(st, BUSY, failed), st)
  })
}
test('afterFail: every other refusal is shown, and so is this one when nothing runs', () => {
  assert.equal(afterFail({ s: 'signing', q: {}, snap: quotedFor }, new Error('Not enough USDC'), failed), failed)
  assert.equal(afterFail({ s: 'idle' }, BUSY, failed), failed)
})

const leg = (mint, status, outAmount = '100') => ({ assetId: mint, mint, status, outAmount, decimals: 6, multiplier: 1, symbol: 'NVDA', name: 'Nvidia' })
const order = (id, createdAt, ...legs) => ({ id, createdAt, owner: 'A', week: 'w', legs })
const orders = [
  order('a', 100, leg('xstocks-8', 'confirmed')),
  order('b', 300, leg('backpack-6', 'confirmed')),
  order('c', 200, leg('backpack-6', 'failed')),
  order('d', 400, leg('other', 'confirmed')),
  order('e', 50, leg('xstocks-8', 'confirmed')),
]

test('boughtOf: lists purchases of every issuer token of the company, not only the best one', () => {
  assert.deepEqual(boughtOf(orders, [{ mint: 'xstocks-8' }, { mint: 'backpack-6' }], 'A').map((x) => x.o.id), ['a', 'b', 'c', 'e'])
  assert.deepEqual(boughtOf(orders, [{ mint: 'xstocks-8' }], 'A').map((x) => x.o.id), ['a', 'e'])
})
test('boughtOf: another wallet\'s purchases are not listed, and with no wallet connected nothing is', () => {
  const mixed = [...orders, { ...order('z', 500, leg('xstocks-8', 'sent')), owner: 'B' }]
  assert.deepEqual(boughtOf(mixed, [{ mint: 'xstocks-8' }], 'A').map((x) => x.o.id), ['a', 'e'])
  assert.deepEqual(boughtOf(mixed, [{ mint: 'xstocks-8' }], 'B').map((x) => x.o.id), ['z'])
  assert.deepEqual(boughtOf(mixed, [{ mint: 'xstocks-8' }], undefined), [])
})
test('lastConfirmed: newest confirmed first, never failed ones, at most n', () => {
  const all = boughtOf(orders, [{ mint: 'xstocks-8' }, { mint: 'backpack-6' }], 'A')
  assert.deepEqual(lastConfirmed(all).map((x) => x.o.id), ['b', 'a', 'e'])
  assert.deepEqual(lastConfirmed(all, 2).map((x) => x.o.id), ['b', 'a'])
})
