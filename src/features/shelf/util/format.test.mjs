import assert from 'node:assert/strict'
import { test } from 'node:test'

import { pct } from './format.ts'

test('a percentage that rounds to nothing carries no sign', () => {
  assert.deepEqual([pct(-0.0001), pct(0.0001), pct(-0.57), pct(1.234), pct(null)], ['0.00%', '0.00%', '-0.57%', '+1.23%', 'n/a'])
})
