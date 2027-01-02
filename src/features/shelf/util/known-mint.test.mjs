import '../../basket/test/harness.mjs'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { address } from '@solana/kit'

// The harness swaps the list for its own companies. This is the one the app ships.
const text = readFileSync(new URL('./issuer-mints.ts', import.meta.url), 'utf8')
const { ISSUER_MINTS } = await import('data:text/javascript,' + encodeURIComponent(text.replace(/: Readonly<[^=]*= /, ' = ')))
const { assertKnownMint, UnknownMint } = await import('./known-mint.ts')
const { ISSUER_MINTS: FAKE } = await import('../../basket/test/issuer-mints-double.mjs')
const catalog = JSON.parse(readFileSync(new URL('../../../../server/lib/catalog.json', import.meta.url), 'utf8'))

test('the list: every company of the catalog that xStocks or Ondo offer, and the S&P 500, each token once and a real address', () => {
  const offered = Object.entries(catalog).filter(([, c]) => c.onSolana).flatMap(([id, c]) => c.issuers.filter((i) => i === 'xStocks' || i === 'Ondo Finance').map((i) => id + ' ' + i))
  const listed = Object.entries(ISSUER_MINTS).flatMap(([id, r]) => Object.keys(r).map((i) => id + ' ' + i))
  assert.deepEqual(listed.sort(), [...offered, 'sp500 xStocks', 'sp500 Ondo Finance'].sort())
  const mints = Object.values(ISSUER_MINTS).flatMap((r) => Object.values(r))
  assert.equal(new Set(mints).size, mints.length)
  for (const m of mints) address(m)
  assert.equal(ISSUER_MINTS.netflix.xStocks, 'XsEH7wWfJJu2ZT3UCFeVfALnVA6CP5ur7Ee11KmzVpL')
  assert.equal(ISSUER_MINTS['coca-cola'].xStocks, 'XsaBXg8dU5cPM6ehmVctMkVqoiRG2ZjMo1cyBJ3AykQ')
})

test('the check: only the exact token of that company and that issuer passes', () => {
  assertKnownMint('aapl', 'xStocks', FAKE.aapl.xStocks)
  for (const [company, issuer, mint] of [
    ['aapl', 'xStocks', FAKE.nvda.xStocks],
    ['aapl', 'Ondo Finance', FAKE.aapl.xStocks],
    ['nvda', 'xStocks', FAKE.aapl.xStocks],
    ['unknown', 'xStocks', FAKE.aapl.xStocks],
    ['aapl', null, FAKE.aapl.xStocks],
    ['aapl', undefined, FAKE.aapl.xStocks],
    ['aapl', 'constructor', FAKE.aapl.xStocks],
    ['constructor', 'name', 'Object'],
    ['__proto__', 'x', undefined],
    ['aapl', 'xStocks', undefined],
  ])
    assert.throws(() => assertKnownMint(company, issuer, mint), UnknownMint, [company, issuer, mint].join())
})
