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
  assert.match(screen, /shelfApi\.wallet\(owner!, heldStocks\(bal, stocks\.mints\)\)/)
  assert.doesNotMatch(screen, /Object\.keys\(bal\)/)
})

test('a failed list call keeps the last good list and says it failed', async () => {
  const { loadStockMints } = await import('./stock-mints.ts')
  const disk = new Map()
  const kept = { getString: (k) => disk.get(k), set: (k, v) => void disk.set(k, v) }
  const down = async () => {
    throw new Error('502')
  }
  assert.deepEqual(await loadStockMints(down, kept), { failed: true, mints: null })
  assert.deepEqual(await loadStockMints(async () => ({ mints: ['KOx'] }), kept), { failed: false, mints: ['KOx'] })
  assert.deepEqual(await loadStockMints(down, kept), { failed: true, mints: ['KOx'] })
  const screen = fs.readFileSync(new URL('../ui/wallet-holdings.tsx', import.meta.url), 'utf8')
  assert.match(screen, /listFailed: stocks\.failed/)
  assert.match(screen, /listFailed \? <Text[^>]*>The list of stock tokens could not be loaded/)
  assert.match(screen, /!q\.data\.listFailed && held\.length === 0/)
})
