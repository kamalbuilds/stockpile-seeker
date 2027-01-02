import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import '../test/harness.mjs'

const { checkLabel, checkLine } = await import('./check-words.ts')
const { buyProblem } = await import('./problems.ts')
const { UPDATE_NOTE, UPDATE_TO_BUY, UPDATE_URL } = await import('./update-words.ts')

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const read = (rel) => readFileSync(path.join(src, rel), 'utf8')

test('update: the link is the project release page, written into the app, and no screen takes a link from our service', () => {
  assert.equal(UPDATE_URL, 'https://github.com/kamalbuilds/stockpile-seeker/releases/latest')
  assert.deepEqual(read('features/basket/ui/update-needed.tsx').match(/openURL\([^)]*\)/g), ['openURL(UPDATE_URL)'])
  assert.ok(!/url|link|href/i.test(read('features/shelf/data-access/app-config.ts').split('export interface AppConfig')[1].split('}')[0]))
})

test('update: the words say what stopped, what to do and that nothing was lost, without a dash', () => {
  assert.equal(UPDATE_TO_BUY.title, 'Update to keep buying')
  assert.match(UPDATE_TO_BUY.holdings, /still see and sell/)
  for (const text of Object.values(UPDATE_NOTE)) assert.ok(!/buy/i.test(text), 'the note stands where buying may be refused: ' + text)
  for (const w of [UPDATE_TO_BUY, UPDATE_NOTE]) assert.ok(!/[\u2013\u2014]/.test(Object.values(w).join(' ')))
})

test('update: every screen that can open the wallet for a trade knows about it, the sale only as a note, and the shelf with the holdings never', () => {
  const buys = ['features/basket/basket-feature-home.tsx', 'features/basket/ui/order-receipt.tsx', 'features/shelf/ui/buy-panel.tsx']
  for (const rel of buys) assert.ok(read(rel).includes('useUpdateNeeded()') && read(rel).includes('<UpdateNeeded />'), rel)
  const sale = read('features/sell/sell-feature-sell.tsx')
  assert.ok(sale.includes('<UpdateNote sale />') && !sale.includes('<UpdateNeeded'))
  const trades = readdirSync(path.join(src, 'features'), { recursive: true }).filter((f) => f.endsWith('.tsx') && /\b(buyBasket|executeBuy|sellToken|retryLegs)\(/.test(read('features/' + f)))
  assert.deepEqual(trades.sort(), ['basket/ui/open-basket.tsx', 'basket/ui/order-receipt.tsx', 'sell/sell-feature-sell.tsx', 'shelf/ui/buy-panel.tsx'], 'a new trading screen needs the update check too')
  for (const rel of ['features/shelf/shelf-feature-shelf.tsx', 'features/shelf/ui/wallet-holdings.tsx']) assert.ok(!/UpdateNe|UpdateNo/.test(read(rel)), rel)
})

test('progress: the button counts the legs, and a wait for Jupiter is named with its seconds', () => {
  const at = { n: 2, name: 'Apple', of: 5 }
  assert.equal(checkLabel(null, 'Checking every leg'), 'Checking every leg')
  assert.equal(checkLabel(at, 'x'), 'Checking 2 of 5')
  assert.equal(checkLine(null, null), null)
  assert.equal(checkLine(at, null), 'Apple: price, cost to sell back, and a test run on Solana.')
  assert.equal(checkLine(at, 1), 'Apple: price, cost to sell back, and a test run on Solana. Jupiter answers a few price checks at a time. The next one goes out in 1 second.')
  assert.match(checkLine(null, 6), /in 6 seconds\.$/)
})

test('busy: Jupiter being at its limit is its own problem with a second try, not a failed token', () => {
  const p = buyProblem(new Error('Jupiter is limiting price checks from your connection right now, so nothing was bought or sold. Try again in a minute.'), 'Not started')
  assert.deepEqual([p.title, p.next], ['Too many price checks', 'again'])
  assert.match(p.text, /nothing was bought/)
})
