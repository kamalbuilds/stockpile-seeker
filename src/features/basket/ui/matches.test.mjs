import assert from 'node:assert/strict'
import { test } from 'node:test'

import { movedLine, readMoved } from './matches.ts'

const OWNER = 'Owner1111111111111111111111111111111111111'
const STOCK = 'Stock111111111111111111111111111111111111'
const USDC = 'Usdc1111111111111111111111111111111111111'
const WSOL = 'Wsol1111111111111111111111111111111111111'
const bal = (owner, mint, amount) => ({ owner, mint, uiTokenAmount: { amount: String(amount) } })

const buyWithUsdc = {
  blockTime: 1_700_000_000n,
  meta: {
    err: null,
    preBalances: [5_000_000_000n],
    postBalances: [4_999_995_000n],
    preTokenBalances: [bal(OWNER, USDC, 5_000_000), bal(OWNER, STOCK, 100), bal('someone else', STOCK, 9_000_000)],
    postTokenBalances: [bal(OWNER, USDC, 4_000_000), bal(OWNER, STOCK, 500_100), bal('someone else', STOCK, 1)],
  },
  transaction: { message: { accountKeys: [OWNER] } },
}

test('a purchase paid in USDC reads only the owner own balance change', () => {
  const m = readMoved(buyWithUsdc, OWNER, STOCK, USDC, false)
  assert.equal(m.stock, 500_000n)
  assert.equal(m.money, -1_000_000n)
  assert.equal(m.at, 1_700_000_000_000)
  assert.equal(movedLine(m, { decimals: 6, multiplier: 2 }, false), 'Bought 1 × share price for $1.00 USDC')
})

test('a purchase paid in SOL counts the lamports the wallet gave up', () => {
  const tx = {
    blockTime: null,
    meta: {
      err: null,
      preBalances: [2_000_000_000],
      postBalances: [1_990_000_000],
      preTokenBalances: [bal(OWNER, STOCK, 0)],
      postTokenBalances: [bal(OWNER, STOCK, 250_000)],
    },
    transaction: { message: { accountKeys: [OWNER, 'other'] } },
  }
  const m = readMoved(tx, OWNER, STOCK, WSOL, true)
  assert.equal(m.money, -10_000_000n)
  assert.equal(m.at, null)
  assert.equal(movedLine(m, { decimals: 6, multiplier: 1 }, true), 'Bought 0.25 × share price for 0.01000 SOL')
})

test('a sale shows the stock leaving and the USDC arriving', () => {
  const tx = {
    meta: {
      err: null,
      preBalances: [1n],
      postBalances: [1n],
      preTokenBalances: [bal(OWNER, STOCK, 3_000_000), bal(OWNER, USDC, 0)],
      postTokenBalances: [bal(OWNER, STOCK, 1_000_000), bal(OWNER, USDC, 4_500_000)],
    },
    transaction: { message: { accountKeys: [OWNER] } },
  }
  const m = readMoved(tx, OWNER, STOCK, USDC, false)
  assert.equal(movedLine(m, { decimals: 6, multiplier: 1 }, false), 'Sold 2 × share price for $4.50 USDC')
})

test('a failed transaction, an unreadable one and an unknown share size say nothing', () => {
  assert.equal(readMoved({ ...buyWithUsdc, meta: { ...buyWithUsdc.meta, err: { InstructionError: [0, 'x'] } } }, OWNER, STOCK, USDC, false), null)
  assert.equal(readMoved({ ...buyWithUsdc, meta: null }, OWNER, STOCK, USDC, false), null)
  const m = readMoved(buyWithUsdc, OWNER, STOCK, USDC, false)
  assert.equal(movedLine(m, { decimals: 6, multiplier: null }, false), null)
  assert.equal(movedLine({ ...m, stock: 0n }, { decimals: 6, multiplier: 1 }, false), null)
})
