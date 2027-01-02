import { render, ui } from '../test/render-double.mjs'
import { MINT, quote, restart, setup, SRC } from '../test/harness.mjs'
import { disk } from '../test/mmkv-double.mjs'

import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

const LINK = 'https://github.com/kamalbuilds/stockpile-seeker/releases/latest'
const INVITES = /keep buying|you buy|approve|basket opens/i

// The screens as they stand with one word from our service about versions and one about the country.
async function screens({ minVersion, gate, country = 'AE', hold }) {
  const ctx = await setup({ country: country ?? 'AE', worldTweaks: (w) => hold && (w.hold[w.mintOf('aapl')] = hold) })
  if (country === null) {
    disk.set('spend:spend', JSON.stringify({ ...JSON.parse(disk.get('spend:spend')), country }))
    await restart(ctx)
  }
  const load = (rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
  const config = await load('features/shelf/data-access/app-config.ts')
  config.$config.set({ ...config.BUILT_IN, minVersion })
  const { $answers } = await load('features/basket/util/buy-gate.ts')
  $answers.set(gate ? { [country ?? '']: gate } : {})
  const flag = await load('features/basket/ui/setup-flag.ts')
  flag.finishSetup()
  ui.wallet = ctx.wallet
  return { ctx, load }
}
const ALLOWED = { state: 'allowed' }
const REFUSED = { reason: 'Buying is not available in your country. You can still view and sell holdings.', state: 'refused' }

test('basket: a version too old to buy shows the update where buying is allowed, and its one button opens the address built into the app', async () => {
  const { load } = await screens({ gate: ALLOWED, minVersion: '0.9.0' })
  const { BasketFeatureHome } = await load('features/basket/basket-feature-home.tsx')
  const s = render(BasketFeatureHome)
  assert.match(s.text, /Update to keep buying/)
  assert.match(s.text, /0\.9\.0 or newer/)
  assert.ok(!s.buttons.some((b) => /review|approve|skip/i.test(b ?? '')))
  await s.press('Get the new version')
  assert.deepEqual(ui.opened, [LINK])
  s.press('See what you hold')
  assert.deepEqual(ui.routes, ['/shelf'])
})

for (const [what, gate, country, said] of [
  ['refused', REFUSED, 'AE', /Buying is off/],
  ['not checked yet', undefined, 'AE', /Not checked yet/],
  ['not chosen', undefined, null, /Where do you live\?/],
])
  test('basket: where the country is ' + what + ' the update invites nobody to buy, and the notice about the country stays', async () => {
    const { load } = await screens({ country, gate, minVersion: '0.9.0' })
    const { BasketFeatureHome } = await load('features/basket/basket-feature-home.tsx')
    const s = render(BasketFeatureHome)
    assert.match(s.text, said)
    assert.match(s.text, /Update Stockpile/)
    assert.ok(!INVITES.test(s.text), s.text.match(INVITES)?.[0])
    await s.press('Get the new version')
    assert.deepEqual(ui.opened, [LINK])
  })

test('basket: with no word about versions there is no update, whatever the country', async () => {
  for (const minVersion of [null, '0.5.0', '0.0.0'])
    for (const gate of [ALLOWED, REFUSED, undefined]) {
      const { load } = await screens({ gate, minVersion })
      const { BasketFeatureHome } = await load('features/basket/basket-feature-home.tsx')
      assert.ok(!/Update/.test(render(BasketFeatureHome).text))
    }
})

test('sale: no word from our service takes the sell button away: the update stands beside a sale that can be reviewed', async () => {
  for (const minVersion of ['0.9.0', '9999.9999.9999'])
    for (const gate of [ALLOWED, REFUSED, undefined]) {
      const { ctx, load } = await screens({ gate, hold: 200_000_000n, minVersion })
      const { SellFeatureSell } = await load('features/sell/sell-feature-sell.tsx')
      const owner = ctx.wallet.account.address
      const s = render(SellFeatureSell, { id: 'aapl', mint: MINT('aapl') }, [
        [['sell-holding', owner, MINT('aapl')], { balance: 200_000_000n, decimals: 8, frozen: false, mint: MINT('aapl'), multiplier: 1, program: 'x' }],
        [['sell-reference', owner, MINT('aapl'), 'aapl'], { assetId: 'aapl', name: 'Apple', price: 100, solPrice: 200, symbol: 'AAPLx' }],
      ])
      assert.match(s.text, /Update Stockpile/)
      assert.match(s.text, /You can sell here as before/)
      assert.ok(s.buttons.includes('Review sale'), s.buttons.join())
      assert.equal(ui.pressed.find((b) => b.label === 'Review sale').disabled, false)
      await s.press('Get the new version')
      assert.deepEqual(ui.opened, [LINK])
    }
})

const page = (best, over = {}) => ({
  best,
  brands: [],
  buyRefusal: null,
  chart: [],
  close: null,
  id: 'aapl',
  image: null,
  issuerCountAllChains: 2,
  issuers: [{ buy: true, decimals: 8, issuer: 'xStocks', liquidityUsd: 4e5, mint: MINT('aapl'), multiplier: 1, name: 'Apple', pool: null, premiumPct: 0, price: 100, routable: true, symbol: 'AAPLx', volume24hUsd: 1 }],
  minLiquidityUsd: 25_000,
  name: 'Apple',
  reference: { change24hPct: 0, change7dPct: 0, price: 100, updatedAt: null },
  session: null,
  symbol: 'AAPL',
  type: 'stock',
  ...over,
})

test('stock page: our service offers an old version no token, and the page says that the version is too old, not that the company has no market', async () => {
  const { load } = await screens({ gate: ALLOWED, minVersion: '0.9.0' })
  const { ShelfFeatureAsset } = await load('features/shelf/shelf-feature-asset.tsx')
  const show = () => render(ShelfFeatureAsset, { id: 'aapl' }, [[['asset', 'aapl', 'AE'], page(null)]])
  const s = show()
  assert.match(s.text, /too old to buy/)
  assert.match(s.text, /Update to keep buying/)
  assert.ok(!/No Solana version/.test(s.text))
  const blocked = await screens({ gate: REFUSED, minVersion: '0.9.0' })
  const t = render((await blocked.load('features/shelf/shelf-feature-asset.tsx')).ShelfFeatureAsset, { id: 'aapl' }, [[['asset', 'aapl', 'AE'], page(null)]]).text
  assert.match(t, /Buying is not available in your country/)
  assert.ok(!INVITES.test(t))
  const fine = await screens({ gate: ALLOWED, minVersion: null })
  const u = render((await fine.load('features/shelf/shelf-feature-asset.tsx')).ShelfFeatureAsset, { id: 'aapl' }, [[['asset', 'aapl', 'AE'], page(null)]]).text
  assert.match(u, /No Solana version/)
})

test('review: every quantity says "about", and "at least" what the signed bytes promise, rounded down', async () => {
  const { ctx, load } = await screens({ gate: ALLOWED, minVersion: null })
  const { RetryReview } = await load('features/basket/ui/retry-review.tsx')
  const { leastText, sharesText } = await load('features/basket/ui/legs.ts')
  const q = await quote(ctx)
  const s = render(RetryReview, { quote: q })
  for (const l of q.legs) assert.ok(s.text.includes(`about ${sharesText(l.shares)}, at least ${leastText(l.minShares)}`), l.assetId + ' in ' + s.text)
  assert.equal(sharesText(0.014999), '0.015 × share price')
  assert.equal(leastText(0.014999), '0.01499 × share price')
  assert.equal(leastText(2.9999), '2.999 × share price')
  for (let n = 0.00001; n < 5; n *= 1.37) assert.ok(parseFloat(leastText(n)) <= n, String(n))
})
