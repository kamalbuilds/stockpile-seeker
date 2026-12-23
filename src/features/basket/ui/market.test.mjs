import assert from 'node:assert/strict'
import { test } from 'node:test'

import { marketClosed, nyseHolidays } from './market.ts'

const at = (y, m, d, h = 12) => new Date(Date.UTC(y, m - 1, d, h + 5)).getTime()

test('25 Dec 2026 and 1 Jan 2027, both Fridays, are closed', () => {
  assert.equal(marketClosed(at(2026, 12, 25)), true)
  assert.equal(marketClosed(at(2027, 1, 1)), true)
})

test('weekends are closed, ordinary weekdays are open', () => {
  assert.equal(marketClosed(at(2026, 12, 26)), true)
  assert.equal(marketClosed(at(2026, 12, 27)), true)
  assert.equal(marketClosed(at(2026, 12, 23)), false)
  assert.equal(marketClosed(at(2026, 12, 24)), false)
})

test('observed and floating holidays', () => {
  const h26 = nyseHolidays(2026)
  for (const d of ['2026-01-19', '2026-02-16', '2026-04-03', '2026-05-25', '2026-06-19', '2026-07-03', '2026-09-07', '2026-11-26', '2026-12-25']) assert.ok(h26.has(d), d)
  const h27 = nyseHolidays(2027)
  for (const d of ['2027-01-01', '2027-01-18', '2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24']) assert.ok(h27.has(d), d)
  assert.equal(nyseHolidays(2022).has('2021-12-31'), false)
})

test('the day is read in New York, not UTC', () => {
  assert.equal(marketClosed(Date.UTC(2026, 11, 25, 3)), false)
  assert.equal(marketClosed(Date.UTC(2026, 11, 25, 6)), true)
})
