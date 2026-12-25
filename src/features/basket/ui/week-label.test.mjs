import assert from 'node:assert/strict'
import { test } from 'node:test'

import { fridayLabel } from './week-label.ts'

test('a past Friday is labelled with the weekday once', () => {
  const label = fridayLabel('2026-12-25')
  assert.equal(label.split('Friday').length, 2, label)
  assert.match(label, /25/)
  assert.match(label, /2026/)
})
