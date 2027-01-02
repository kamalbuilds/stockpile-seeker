import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

import { heldStocks } from './stock-mints.ts'

test('only held stock tokens are named to the wallet route; with no list, none are', () => {
  const balances = { AAPLx: 1, BONK: 5_000_000, USDC: 20, GONE: 0 }
  assert.deepEqual(heldStocks(balances, ['AAPLx', 'TSLAx', 'GONE']), ['AAPLx'])
  assert.deepEqual(heldStocks(balances, null), [])
  assert.deepEqual(heldStocks(null, ['AAPLx']), [])
  const screen = fs.readFileSync(new URL('../ui/wallet-holdings.tsx', import.meta.url), 'utf8')
  assert.match(screen, /shelfApi\.wallet\(owner!, heldStocks\(bal, stocks\?\.mints \?\? null\)\)/)
  assert.doesNotMatch(screen, /Object\.keys\(bal\)/)
})
