import assert from 'node:assert/strict'
import { test } from 'node:test'

import { shareCardSvg, shareMessage, shareUrl } from './share-card.ts'

const companies = [
  { id: 'coca-cola', name: 'Coca-Cola', micros: 2_000_000, owner: '2nMHvy2QDvWLrhZVm9kNWNHiVgusMEpu6McV58n1SFxk' },
  { id: 'netflix', name: 'Netflix', micros: 2_000_000 },
  { id: 'netflix', name: 'Netflix' },
  { id: 'sp500', name: 'S&P 500 index' },
]
const words = (svg) => [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1])

test('the card names each company once and shows no amount or address', () => {
  for (const kind of ['scan', 'basket']) {
    const shown = words(shareCardSvg(kind, companies))
    assert.equal(shown.filter((w) => w === 'Netflix').length, 1)
    assert.ok(shown.includes('Coca-Cola') && shown.includes('S&P 500 index'))
    const all = shown.join(' ').replace('S&P 500 index', '')
    assert.doesNotMatch(all, /[$€£]|\d|2nMHvy/)
  }
})

test('the message and the link carry names and ids only', () => {
  const url = shareUrl('https://x.test', companies)
  assert.equal(url, 'https://x.test/s?b=coca-cola,netflix,sp500')
  assert.equal(shareMessage('basket', companies, url), `My Friday basket: Coca-Cola, Netflix and S&P 500 index. A little of what I already pay for, held in my own wallet. ${url}`)
  assert.equal(shareMessage('scan', [companies[0]], url), `I scanned a Coca-Cola product. There is a tokenized stock for that company. ${url}`)
})

test('a name cannot open a tag, and a long one is cut to fit', () => {
  const svg = shareCardSvg('scan', [{ id: 'a', name: '<g>Anheuser-Busch InBev Holdings' }])
  assert.ok(words(svg).includes('gAnheuser-Busch InB…'))
})
