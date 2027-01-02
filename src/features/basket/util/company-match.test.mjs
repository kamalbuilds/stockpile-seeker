import assert from 'node:assert/strict'
import { test } from 'node:test'

import lookup from '../../../../server/api/lookup.js'
import { scanStatement } from './statement.ts'

// Loaded at run time: eslint's import plugin cannot parse the JSON import attribute in match.js.
const { catalog, matchCompany } = await import('../../../../server/lib/match.js')
const companies = Object.entries(catalog).map(([id, c]) => ({ id, ...c }))

// [owner, brands, title] as Open Food Facts states them, and the only acceptable answer.
const SCANS = [
  [null, "Martinelli's", '100% Apple Juice', null],
  ['S. Martinelli & Company', "Martinelli's", '100% Apple Juice', null],
  [null, null, 'Organic Apple Juice', null],
  [null, 'Apple & Eve', 'Juice', null],
  [null, 'Gold Peak', 'Sweet Tea', null],
  [null, 'Gold Medal', 'Flour', null],
  [null, 'Gold', 'Gold', null],
  [null, "Martinelli's", 'Oreo Cookies', null],
  [null, 'Acme Bakery', 'Coca-Cola Zero Sugar', null],
  [null, null, 'Doritos Nacho Cheese', null],
  [null, 'Nestlé, Froneri, Nuii', 'Panna e pistacchi dell’Anatolia', null],
  [null, 'Jordans', 'Country Crisp', null],
  ['Apple', 'Apple', 'iPhone', 'apple'],
  [null, 'Coca-Cola', 'Coca-Cola Zero', 'coca-cola'],
  [null, 'Lay’s', 'Classic', 'pepsico'],
  [null, 'Tide', 'Pods', 'procter-gamble'],
  [null, 'Doritos,Frito-Lay', 'Nacho Cheese', 'pepsico'],
  ['The Procter & Gamble Company', 'Tide', 'Pods', 'procter-gamble'],
]

test('a barcode scan never offers a company that only a title or an ordinary word points at', async () => {
  for (const [owner, brands, title, want] of SCANS) {
    assert.equal(matchCompany(owner, brands)?.id ?? null, want, `${owner} / ${brands} / ${title}`)
    const real = globalThis.fetch
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ status: 1, product: { product_name: title, brands, brand_owner: owner } }))
    let body
    const res = { setHeader() {}, status: () => res, json: (b) => ((body = b), res) }
    try {
      await lookup({ headers: {}, query: { code: '0123456789012' } }, res)
    } finally {
      globalThis.fetch = real
    }
    assert.equal(body.company?.id ?? null, want, `route: ${brands} / ${title}`)
  }
})

const LINES = [
  ['APPLE.COM/BILL', 'apple'],
  ['APPLE STORE #R123', 'apple'],
  ['TARGET 00012345', 'target'],
  ['AMAZON MKTPLACE', 'amazon'],
  ['NETFLIX.COM', 'netflix'],
  ['APPLE VALLEY ORCHARD', null],
  ["GOLD'S GYM", null],
  ['GOLD STAR CHILI', null],
  ["JORDAN'S FURNITURE", null],
  ['SURFACE SOLUTIONS', null],
  ['DAWN BAKERY', null],
  ['CIRCLE K 4411', null],
]

test('a statement line never counts toward a company that an ordinary word points at', () => {
  const out = scanStatement(
    LINES.map(([m]) => `2026-12-28,${m},-12.00`).join('\n'),
    companies,
    Date.parse('2027-01-02'),
  )
  assert.deepEqual(
    out.rows.map((r) => [r.merchant, r.company?.id ?? null]),
    LINES.map(([m, id]) => [m.replace(/ #.*| \d+$/, ''), id]),
  )
})
