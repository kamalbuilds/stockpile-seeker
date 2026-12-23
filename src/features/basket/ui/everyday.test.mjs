import assert from 'node:assert/strict'
import { test } from 'node:test'

import { CURRENCIES } from '../util/statement.ts'
import { EVERYDAY, everydayFirst, suggestedCents } from './everyday.ts'

const companies = ['nvidia', 'tesla', 'apple', 'costco', 'netflix', 'amazon', 'starbucks', 'zzz-unlisted'].map((id) => ({ id }))

test('everyday brands come before Nvidia and Tesla, the rest keep their order', () => {
  const ids = everydayFirst(companies).map((c) => c.id)
  assert.ok(ids.indexOf('amazon') < ids.indexOf('nvidia'))
  assert.ok(ids.indexOf('starbucks') < ids.indexOf('tesla'))
  assert.deepEqual(ids.slice(-3), ['zzz-unlisted', 'nvidia', 'tesla'])
  assert.equal(ids.length, companies.length)
})

test('the list leads with what most people pay for and every entry has a sensible cadence', () => {
  assert.equal(EVERYDAY[0].id, 'amazon')
  for (const e of EVERYDAY) assert.ok(['week', 'month'].includes(e.every) && e.usd > 0, e.id)
  assert.equal(new Set(EVERYDAY.map((e) => e.id)).size, EVERYDAY.length)
})

test('a suggested amount exists in every supported currency and reads like a price tag', () => {
  for (const code of CURRENCIES) {
    const cents = suggestedCents(20, code)
    assert.ok(Number.isInteger(cents) && cents > 0, code)
    assert.equal(cents % 100, 0, code)
  }
  assert.equal(suggestedCents(20, 'USD'), 2000)
  assert.equal(suggestedCents(20, 'JPY'), 300000)
  assert.equal(suggestedCents(20, 'INR'), 170000)
  assert.equal(suggestedCents(1, 'VND'), 2500000)
})
