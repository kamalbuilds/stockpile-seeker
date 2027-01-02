import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { ISSUERS } from '../../../../server/lib/countries.js'
import { issuerDocs, NOT_SOLD_TO } from './issuer-docs.ts'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8')

test('every issuer that can be bought has its documents linked, and each review shows them', () => {
  for (const issuer of Object.keys(ISSUERS)) assert.equal(issuerDocs([issuer]).length, 1, issuer)
  assert.deepEqual(issuerDocs(['xStocks', 'xStocks', undefined, 'Other']).map((d) => d.url), ['https://assets.backed.fi/legal-documentation'])
  assert.deepEqual(issuerDocs(['Ondo Finance']).map((d) => d.url), ['https://docs.ondo.finance/ondo-stocks/secondary-market-restrictions'])
  // Each review shows them exactly while a review is on screen.
  assert.match(read('features/basket/ui/open-basket.tsx'), /\{!closed && reviewing && quoted \? <IssuerDocs issuers=\{quoted\.legs\.map\(\(l\) => l\.issuer\)\} \/> : null\}/)
  assert.match(read('features/shelf/ui/buy-panel.tsx'), /\{st\.s === 'quoted' \? <IssuerDocs issuers=\{\[issuer\.issuer\]\} \/> : null\}/)
  assert.match(read('features/basket/ui/order-receipt.tsx'), /\{look \? <IssuerDocs issuers=\{look\.quote\.legs\.map\(\(l\) => l\.issuer\)\} \/> : null\}/)
})

test('what a buyer is held to is said for xStocks only, and each basket review says who may not buy', () => {
  assert.match(issuerDocs(['xStocks'])[0].says, /^By buying, the issuer treats you as having read its prospectus and this token's final terms.*lose the full amount\.$/)
  assert.equal(issuerDocs(['Ondo Finance'])[0].says, undefined)
  assert.match(read('features/basket/ui/issuer-docs.tsx'), /\{d\.says \? </)
  assert.match(NOT_SOLD_TO, /US persons/)
  for (const review of ['open-basket', 'retry-review']) assert.match(read(`features/basket/ui/${review}.tsx`), /\{NOT_SOLD_TO\}/, review)
})

test('no screen calls a token amount shares, or says the buyer owns the company', () => {
  const files = fs.readdirSync(SRC, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !/test/.test(f))
  // A token follows a share price; it is never called a share.
  const bad = /Own the company|own a piece|you own|shareholder|\} shares\b|' shares'|shares held|Your stocks live|tokeni[sz]ed (stock )?shares?\b|share size|index share/i
  assert.deepEqual(files.filter((f) => bad.test(read(f).replace(/^\s*\/\/.*$/gm, ''))), [])
  assert.doesNotMatch(fs.readFileSync(path.join(SRC, '../README.md'), 'utf8'), bad)
  assert.match(read('features/basket/basket-feature-home.tsx'), /<CoinGeckoAttribution what="Company names, logos and prices" \/>/)
  for (const screen of ['setup', 'spend', 'history', 'statement']) assert.match(read(`features/basket/basket-feature-${screen}.tsx`), /<CoinGeckoAttribution /, screen)
  assert.match(read('features/sell/sell-feature-sell.tsx'), /<CoinGeckoAttribution what="Reference price" \/>/)
})
