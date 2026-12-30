import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lastCloseMs, sessionAt } from '../lib/session.js'

const at = (iso) => Date.parse(iso)

test('24 Dec 2026 closes at 13:00 ET, not 16:00', () => {
  assert.equal(sessionAt(at('2026-12-24T17:59:00Z')), 'OPEN') // 12:59 EST
  assert.equal(sessionAt(at('2026-12-24T18:00:00Z')), 'CLOSED') // 13:00 EST
  assert.equal(sessionAt(at('2026-12-24T20:30:00Z')), 'CLOSED') // 15:30 EST
})

test('the other early closes shut at 13:00 ET', () => {
  assert.equal(sessionAt(at('2026-11-27T17:59:00Z')), 'OPEN')
  assert.equal(sessionAt(at('2026-11-27T18:00:00Z')), 'CLOSED')
  assert.equal(sessionAt(at('2028-07-03T16:59:00Z')), 'OPEN') // 12:59 EDT
  assert.equal(sessionAt(at('2028-07-03T17:00:00Z')), 'CLOSED')
  assert.equal(sessionAt(at('2028-11-24T17:59:00Z')), 'OPEN')
  assert.equal(sessionAt(at('2028-11-24T18:00:00Z')), 'CLOSED')
})

test('a normal day still closes at 16:00 ET', () => {
  assert.equal(sessionAt(at('2026-12-23T20:59:00Z')), 'OPEN')
  assert.equal(sessionAt(at('2026-12-23T21:00:00Z')), 'CLOSED')
})

test('holidays after January 2027 are closed', () => {
  for (const day of ['2027-02-15', '2027-03-26', '2027-05-31', '2027-06-18', '2027-07-05', '2027-09-06', '2027-11-25', '2027-12-24', '2028-04-14']) {
    assert.equal(sessionAt(at(day + 'T16:00:00Z')), 'CLOSED', day)
  }
  assert.equal(sessionAt(at('2027-03-25T16:00:00Z')), 'OPEN', 'Thursday before Good Friday')
})

test('lastCloseMs lands on the early close and skips holidays', () => {
  assert.equal(new Date(lastCloseMs(at('2026-12-28T15:00:00Z'))).toISOString(), '2026-12-24T18:00:00.000Z')
  assert.equal(new Date(lastCloseMs(at('2027-03-27T15:00:00Z'))).toISOString(), '2027-03-25T20:00:00.000Z') // Good Friday skipped, EDT
})
