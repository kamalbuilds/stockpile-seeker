import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { eventRoute } from '../api/event.js'
import { limiter, recordPath } from '../lib/usage.js'

const ID = 'a'.repeat(32)
const TODAY = '2027-01-08'

const call = async (route, body, { method = 'POST', headers = {} } = {}) => {
  const out = { headers: {} }
  const res = {
    setHeader: (k, v) => (out.headers[k.toLowerCase()] = v),
    status: (s) => ((out.status = s), res),
    json: (b) => ((out.body = b), res),
  }
  await route({ method, headers, body }, res)
  return out
}

test('only the three known fields with known values are recorded', () => {
  assert.equal(recordPath({ id: ID, event: 'first_open' }, TODAY), `usage/${ID}/first_open`)
  assert.equal(recordPath({ id: ID, event: 'basket_bought', week: '2027-01-08' }, TODAY), `usage/${ID}/basket_bought.2027-01-08`)
  const bad = [
    null,
    'first_open',
    [],
    { event: 'first_open' },
    { id: 'A'.repeat(32), event: 'first_open' },
    { id: ID + '/x', event: 'first_open' },
    { id: ID, event: 'scan' },
    { id: ID, event: 'first_open', wallet: '2nMHvy2QDvWLrhZVm9kNWNHiVgusMEpu6McV58n1SFxk' },
    { id: ID, event: 'basket_bought', micros: 5000000, week: '2027-01-08' },
    { id: ID, event: 'first_open', week: '2027-01-08' },
    { id: ID, event: 'basket_bought' },
    { id: ID, event: 'basket_bought', week: '2027-01-07' }, // a Thursday
    { id: ID, event: 'basket_bought', week: '2027-01-15' }, // not open yet
    { id: ID, event: 'basket_bought', week: '2026-11-27' }, // before the app had baskets
    { id: ID, event: 'basket_bought', week: '2027-13-01' },
  ]
  for (const body of bad) assert.equal(recordPath(body, TODAY), null, JSON.stringify(body))
})

test('the route stores a good event once and refuses the rest', async () => {
  const saved = []
  const route = eventRoute(async (path) => {
    if (saved.includes(path)) throw new Error('This blob already exists')
    saved.push(path)
  })
  assert.equal((await call(route, { id: ID, event: 'first_scan' })).status, 200)
  assert.equal((await call(route, { id: ID, event: 'first_scan' })).status, 200)
  assert.deepEqual(saved, [`usage/${ID}/first_scan`])
  assert.equal((await call(route, { id: ID, event: 'nope' })).status, 400)
  assert.equal((await call(route, { id: ID, event: 'first_open' }, { method: 'GET' })).status, 405)
  const unreadable = await call(
    async (req, res) =>
      route(
        Object.defineProperty({ ...req }, 'body', {
          get() {
            throw new Error('Invalid JSON')
          },
        }),
        res,
      ),
    null,
  )
  assert.equal(unreadable.status, 400)
  assert.equal(saved.length, 1)
  const down = eventRoute(async () => {
    throw new Error('store suspended')
  })
  assert.equal((await call(down, { id: ID, event: 'first_open' })).status, 503)
})

test('one address is limited, and so is the instance as a whole, until the minute passes', async () => {
  const allow = limiter({ perKey: 2, total: 3 })
  assert.deepEqual([allow('a', 0), allow('a', 1), allow('a', 2), allow('b', 3), allow('c', 4)], [true, true, false, true, false])
  assert.equal(allow('a', 60_000), true)
  const route = eventRoute(async () => {}, limiter({ perKey: 1 }))
  const from = { headers: { 'x-forwarded-for': '203.0.113.7, 10.0.0.1' } }
  assert.equal((await call(route, { id: ID, event: 'first_open' }, from)).status, 200)
  assert.equal((await call(route, { id: ID, event: 'first_scan' }, from)).status, 429)
})

// Five installs with an answer worked out by hand, read on Friday 29 January 2027.
// a: everything, bought 1, 8 and 15 January. b: bought 1 and 15, skipped the 8th. c: bought 8 January only.
// d: first bought 22 January, so neither its second nor its third Friday has closed. e: opened and scanned.
const id = (c) => c.repeat(32)
const DATA = [
  ...['first_open', 'first_scan', 'basket_reviewed', 'basket_bought.2027-01-01', 'basket_bought.2027-01-08', 'basket_bought.2027-01-15', 'share_tapped'].map((e) => `usage/${id('a')}/${e}`),
  ...['first_open', 'basket_reviewed', 'basket_bought.2027-01-01', 'basket_bought.2027-01-15', 'link_opened'].map((e) => `usage/${id('b')}/${e}`),
  ...['first_open', 'first_scan', 'basket_reviewed', 'basket_bought.2027-01-08'].map((e) => `usage/${id('c')}/${e}`),
  ...['first_open', 'basket_reviewed', 'basket_bought.2027-01-22'].map((e) => `usage/${id('d')}/${e}`),
  ...['first_open', 'first_scan'].map((e) => `usage/${id('e')}/${e}`),
  'usage/not-an-id/first_open',
]

const script = fileURLToPath(new URL('../scripts/funnel.mjs', import.meta.url))
const run = (paths) => {
  const file = join(mkdtempSync(join(tmpdir(), 'funnel-')), 'paths.txt')
  writeFileSync(file, paths.join('\n'))
  return execFileSync(process.execPath, [script, '--file', file, '--today', '2027-01-29'], { encoding: 'utf8' })
}

test('the script prints the known funnel for the known data', () => {
  assert.equal(
    run(DATA),
    `Installs                  5
First open                5
First scan                3
First basket reviewed     4
First basket bought       4
Bought the second Friday  1 of 3 (33%), 1 still open
Bought the third Friday   2 of 3 (67%), 1 still open
Tapped share              1
Opened a shared link      1
`,
  )
})
