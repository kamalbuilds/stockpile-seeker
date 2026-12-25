import assert from 'node:assert/strict'
import { test } from 'node:test'

import { windowWords } from './approval-words.ts'

for (const noun of ['purchase', 'sale']) {
  test('the ' + noun + ' words carry no number, so a frozen screen cannot show a stale count', () => {
    for (const left of [null, 90, 60, 45, 44, 31, 16, 15, 8, 1]) {
      const w = windowWords(left, noun)
      assert.doesNotMatch(w.title + ' ' + w.body, /\d/, 'left ' + left)
    }
  })

  test('the ' + noun + ' words say about a minute until the engine gives the real window, then narrow with the clock', () => {
    assert.equal(windowWords(null, noun).title, 'You have about a minute to approve')
    assert.equal(windowWords(60, noun).title, 'You have about a minute to approve')
    assert.equal(windowWords(31, noun).title, 'You have less than a minute to approve')
    assert.equal(windowWords(8, noun).title, 'You have only a few seconds to approve')
    assert.equal(windowWords(8, noun).tone, 'warn')
    assert.equal(windowWords(31, noun).tone, 'ink')
  })

  test('at zero the ' + noun + ' is not called unsent and no second one is invited', () => {
    const w = windowWords(0, noun)
    const said = w.title + ' ' + w.body
    assert.match(said, /Still waiting for your wallet/)
    assert.doesNotMatch(said, /not sent|was not|nothing was|try again|ran out/i)
    assert.match(said, /Do not start another/)
  })
}
