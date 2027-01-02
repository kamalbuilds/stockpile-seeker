import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openWeek } from '../util/basket.ts'
import { fridayReminderTimes, reminderMinute } from './reminder-plan.ts'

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

test('each phone has its own minute after five and keeps it, so phones that share an address do not all ask at once', () => {
  assert.deepEqual([0, 0.5, 0.9999].map((r) => reminderMinute(undefined, r)), [0, 30, 59])
  for (const kept of ['0', '7', '59']) assert.equal(reminderMinute(kept, 0.5), Number(kept))
  for (const bad of ['60', '-1', 'x', '', '5.5', '007']) assert.equal(reminderMinute(bad, 0.5), 30, bad)
  const t = fridayReminderTimes(at(2026, 12, 21, 9), new Set(), openWeek, 2, 37)
  assert.deepEqual(t.map((ms) => [new Date(ms).getDay(), new Date(ms).getHours(), new Date(ms).getMinutes()]), [[5, 17, 37], [5, 17, 37]])
  const between = new Date(2026, 11, 25, 17, 20).getTime()
  assert.equal(new Date(fridayReminderTimes(between, new Set(), openWeek, 1, 37)[0]).getDate(), 25)
  assert.equal(new Date(fridayReminderTimes(between, new Set(), openWeek, 1, 10)[0]).getDate(), 1)
})
