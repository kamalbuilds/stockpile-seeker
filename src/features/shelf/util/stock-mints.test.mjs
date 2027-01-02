import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

import { heldStocks, holdingsNote, readHoldings } from './stock-mints.ts'

test('only held stock tokens are named to the wallet route; with no list, none are', () => {
  const balances = { AAPLx: 1, BONK: 5_000_000, USDC: 20, GONE: 0 }
  assert.deepEqual(heldStocks(balances, ['AAPLx', 'TSLAx', 'GONE']), ['AAPLx'])
  assert.deepEqual(heldStocks(balances, null), [])
  assert.deepEqual(heldStocks(null, ['AAPLx']), [])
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
  assert.deepEqual([holdingsNote(undefined, 0), holdingsNote({ listFailed: true }, 0), holdingsNote({ listFailed: true }, 2)], [null, 'list-failed', 'list-failed'])
  assert.deepEqual([holdingsNote({ listFailed: false }, 0), holdingsNote({ listFailed: false }, 2)], ['none', null])
})

test('the wallet route is told only the held stock tokens, and a failed list is reported', async () => {
  const told = []
  const service = (mints) => ({ mints, wallet: async (held) => (told.push(held), { held }) })
  const empty = { getString: () => undefined, set: () => undefined }
  const balances = { AAPLx: 1, BONK: 5_000_000, USDC: 20 }
  assert.equal((await readHoldings(balances, service(async () => ({ mints: ['AAPLx'] })), empty)).listFailed, false)
  assert.equal((await readHoldings(balances, service(async () => { throw new Error('502') }), empty)).listFailed, true)
  assert.deepEqual(told, [['AAPLx'], []])
})

test('the wallet card reads through these', () => {
  const screen = fs.readFileSync(new URL('../ui/wallet-holdings.tsx', import.meta.url), 'utf8')
  assert.match(screen, /return readHoldings\(bal, \{ mints: shelfApi\.mints, wallet: \(stocks\) => shelfApi\.wallet\(owner!, stocks\) \}, stockStore\)/)
  assert.match(screen, /note === 'list-failed' \? <Text[^>]*>The list of stock tokens could not be loaded/)
  assert.match(screen, /note === 'none' \? \(/)
  assert.doesNotMatch(screen, /Object\.keys\(bal/)
})
