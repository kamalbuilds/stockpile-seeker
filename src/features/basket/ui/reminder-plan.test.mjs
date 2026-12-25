import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openWeek } from '../util/basket.ts'
import { fridayReminderTimes } from './reminder-plan.ts'

const at = (y, m, d, h = 0) => new Date(y, m - 1, d, h).getTime()
const day = (ms) => new Date(ms).getDate()

test('it covers every coming Friday at 17:00, not one', () => {
  const t = fridayReminderTimes(at(2026, 12, 21, 9), new Set(), openWeek, 4)
  assert.deepEqual(t, [at(2026, 12, 25, 17), at(2027, 1, 1, 17), at(2027, 1, 8, 17), at(2027, 1, 15, 17)])
})

test('a Friday already past 17:00 starts with the next one', () => {
  const t = fridayReminderTimes(at(2026, 12, 25, 18), new Set(), openWeek, 2)
  assert.deepEqual(t, [at(2027, 1, 1, 17), at(2027, 1, 8, 17)])
})

test('a week whose basket is made gets no reminder', () => {
  const t = fridayReminderTimes(at(2026, 12, 25, 5), new Set(['2026-12-25']), openWeek, 3)
  assert.deepEqual(t.map(day), [1, 8, 15])
})

test('the hour holds across the DST change', () => {
  const t = fridayReminderTimes(at(2027, 3, 1), new Set(), openWeek, 8)
  assert.ok(t.every((ms) => new Date(ms).getHours() === 17 && new Date(ms).getDay() === 5))
})
