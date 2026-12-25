import assert from 'node:assert/strict'
import { test } from 'node:test'

import { windowWords } from './approval-words.ts'

test('while time is left it counts down and says nothing is sent without approval', () => {
  const w = windowWords(20, 'purchase')
  assert.match(w.title, /within 20 seconds/)
  assert.equal(w.tone, 'ink')
  assert.equal(windowWords(5, 'sale').tone, 'warn')
})

for (const noun of ['purchase', 'sale']) {
  test('at zero the ' + noun + ' is not called unsent and no second one is invited', () => {
    const w = windowWords(0, noun)
    const said = w.title + ' ' + w.body
    assert.match(said, /Still waiting for your wallet/)
    assert.doesNotMatch(said, /not sent|was not|nothing was|try again|ran out/i)
    assert.match(said, /Do not start another/)
  })
}
