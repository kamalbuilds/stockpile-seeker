import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { ISSUERS } from '../../../../server/lib/countries.js'
import { issuerDocs } from './issuer-docs.ts'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8')

test('every issuer that can be bought has its documents linked, and each review shows them', () => {
  for (const issuer of Object.keys(ISSUERS)) assert.equal(issuerDocs([issuer]).length, 1, issuer)
  assert.deepEqual(issuerDocs(['xStocks', 'xStocks', undefined, 'Other']).map((d) => d.url), ['https://assets.backed.fi/legal-documentation'])
  assert.match(read('features/basket/ui/open-basket.tsx'), /<IssuerDocs issuers=\{quoted\.legs\.map\(\(l\) => l\.issuer\)\} \/>/)
  assert.match(read('features/shelf/ui/buy-panel.tsx'), /st\.s === 'quoted' \? <IssuerDocs issuers=\{\[issuer\.issuer\]\} \/>/)
  assert.match(read('features/basket/ui/order-receipt.tsx'), /<IssuerDocs issuers=\{look\.quote\.legs\.map/)
})

test('no screen calls a token amount shares, or says the buyer owns the company', () => {
  const files = fs.readdirSync(SRC, { recursive: true }).filter((f) => /\.tsx?$/.test(f) && !/test/.test(f))
  const bad = /Own the company|own a piece|you own|shareholder|\} shares\b|' shares'|shares held|Your stocks live/i
  assert.deepEqual(files.filter((f) => bad.test(read(f))), [])
  assert.doesNotMatch(fs.readFileSync(path.join(SRC, '../README.md'), 'utf8'), bad)
  assert.match(read('features/basket/basket-feature-home.tsx'), /<CoinGeckoAttribution what="Company names, logos and prices" \/>/)
  for (const screen of ['setup', 'spend', 'history', 'statement']) assert.match(read(`features/basket/basket-feature-${screen}.tsx`), /<CoinGeckoAttribution /, screen)
})
