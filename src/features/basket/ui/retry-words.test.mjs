import assert from 'node:assert/strict'
import { test } from 'node:test'

import { tokenChange, tokenChangeNotice } from './retry-words.ts'

const same = { name: 'Apple', symbol: 'AAPLx' }
const moved = { name: 'Tesla', symbol: 'TSLAon', issuer: 'Ondo', mintChanged: true }

test('a leg on the same token says nothing about a change', () => {
  assert.equal(tokenChange(same), null)
  assert.equal(tokenChangeNotice([same], (l) => l.name), null)
})

test('a leg on another token of the company says so, with the token and its issuer', () => {
  assert.match(tokenChange(moved), /TSLAon from Ondo, a different token of this company/)
  assert.match(tokenChange({ ...moved, issuer: undefined }), /buys TSLAon, a different token/)
})

test('the notice names only the changed companies', () => {
  const n = tokenChangeNotice([same, moved], (l) => l.name)
  assert.match(n.title, /different token of the same company/)
  assert.match(n.body, /^Tesla: /)
  assert.doesNotMatch(n.body, /Apple/)
})
