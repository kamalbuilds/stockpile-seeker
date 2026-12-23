import assert from 'node:assert/strict'
import { test } from 'node:test'

import { displayName } from './names.ts'

test('people see the company name they know', () => {
  assert.equal(displayName('alphabet-class-a', 'Alphabet Class A'), 'Google')
  assert.equal(displayName('meta-platforms', 'Meta Platforms'), 'Meta')
  assert.equal(displayName('amd', 'Advanced Micro Devices'), 'AMD')
  assert.equal(displayName('logitech-international-s-a', 'Logitech International S.A.'), 'Logitech')
  assert.equal(displayName('diageo-plc', 'Diageo plc'), 'Diageo')
  assert.equal(displayName('brown-forman-corporation-class-b', 'Brown-Forman Corporation (Class B)'), 'Brown-Forman')
  assert.equal(displayName('hormel-foods-corporation', 'Hormel Foods Corporation'), 'Hormel Foods')
})

test('plain names and unknown companies are left alone or only lose a legal suffix', () => {
  assert.equal(displayName('apple', 'Apple'), 'Apple')
  assert.equal(displayName('mcdonald-s', "McDonald's"), "McDonald's")
  assert.equal(displayName('procter-gamble', 'Procter & Gamble'), 'Procter & Gamble')
  assert.equal(displayName('someco', 'Someco Holdings plc'), 'Someco Holdings')
  assert.equal(displayName(null, 'Local Cafe'), 'Local Cafe')
})
