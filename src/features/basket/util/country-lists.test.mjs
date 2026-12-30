import assert from 'node:assert/strict'
import { test } from 'node:test'

import { BLOCKED_COUNTRIES as server } from '../../../../server/lib/basket.js'
import { BLOCKED_COUNTRIES as app, buyBlock } from './basket.ts'

test('the app and the server block the same countries, territories included', () => {
  assert.deepEqual([...app].sort(), [...server].sort())
  for (const c of ['PR', 'GU', 'VI', 'AS', 'MP']) assert.match(buyBlock(c), /not available/, c)
})
