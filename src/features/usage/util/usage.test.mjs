import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createUsage } from './usage.ts'

const WEEK = '2027-01-08'
const EVERY = [['first_scan'], ['basket_reviewed'], ['basket_bought', WEEK], ['share_tapped'], ['link_opened']]

// `net` is what the server saw, in order. `answers` are the taps on the question, one per time it is asked.
function setup({ answers = [], send = () => 'done', erase = () => true } = {}) {
  const disk = new Map()
  const net = []
  const seen = { asked: 0, ids: 0 }
  let at = 1000
  const make = () =>
    createUsage({
      ask: async () => {
        seen.asked++
        return answers.shift()
      },
      erase: async (id) => {
        net.push({ erase: id })
        return erase(id)
      },
      newId: () => String(++seen.ids).repeat(32),
      now: () => at,
      send: async (p) => {
        net.push(p)
        return send(p)
      },
      storage: { getString: (k) => disk.get(k), remove: (k) => disk.delete(k), set: (k, v) => void disk.set(k, v) },
    })
  return { disk, make, net, seen, tick: (t) => (at = t), usage: make() }
}
const names = (net) => net.map((p) => (p.erase ? 'erase ' + p.erase[0] : p.week ? `${p.event}.${p.week}` : p.event))
const bought = (createdAt, week = WEEK) => ({ createdAt, legs: [{ status: 'confirmed' }], week })

test('before a yes nothing is sent or stored and no id is made, and opening the app does not ask', async () => {
  const { usage, make, net, seen, disk } = setup()
  await usage.flush()
  await usage.track('share_tapped')
  await usage.track('link_opened')
  await usage.track('basket_bought', WEEK)
  await usage.trackBought([bought(5000)])
  await make().flush()
  assert.deepEqual([net, seen, [...disk]], [[], { asked: 0, ids: 0 }, []])
})

test('the question comes after a scan or a review, and while it is open nothing leaves the phone', async () => {
  for (const step of ['first_scan', 'basket_reviewed']) {
    let tap
    const disk = new Map()
    const net = []
    let asked = 0
    const usage = createUsage({
      ask: () => (asked++, new Promise((r) => (tap = r))),
      erase: async () => true,
      newId: () => 'a'.repeat(32),
      now: () => 1,
      send: async (p) => (net.push(p), 'done'),
      storage: { getString: (k) => disk.get(k), remove: (k) => disk.delete(k), set: (k, v) => void disk.set(k, v) },
    })
    const first = usage.track(step)
    await usage.track('first_scan')
    await usage.track('share_tapped')
    assert.deepEqual([asked, net, disk.size], [1, [], 0])
    tap(false)
    await first
  }
})

test('No is kept, never asked again, and nothing is ever sent', async () => {
  const { usage, make, net, seen, disk } = setup({ answers: [false] })
  await usage.track('first_scan')
  for (const [event, week] of EVERY) await usage.track(event, week)
  await make().track('basket_reviewed')
  await make().trackBought([bought(5000)])
  await make().flush()
  assert.deepEqual([net, seen, [...disk]], [[], { asked: 1, ids: 0 }, [['consent', 'no']]])
})

test('Yes sends the step just finished and what follows, not what came before', async () => {
  const { usage, net, tick } = setup({ answers: [true] })
  await usage.track('share_tapped')
  await usage.track('link_opened')
  tick(5000)
  await usage.track('basket_reviewed')
  assert.deepEqual(net, [{ event: 'basket_reviewed', id: '1'.repeat(32) }])
  net.length = 0
  await usage.trackBought([
    bought(4000, '2027-01-01'),
    { createdAt: 6000, legs: [{ status: 'sent' }, { status: 'failed' }], week: '2027-01-15' },
    { createdAt: 6000, legs: [{ status: 'failed' }, { status: 'confirmed' }], week: WEEK },
    bought(7000),
  ])
  await usage.track('first_scan')
  await usage.track('first_scan')
  assert.deepEqual(names(net), [`basket_bought.${WEEK}`, 'first_scan'])
})

test('a step that did not get through is sent on a later start, a refused one is not retried', async () => {
  let online = false
  const { usage, make, net } = setup({
    answers: [true],
    send: (p) => {
      if (!online) throw new Error('offline')
      return p.event === 'share_tapped' ? 'drop' : 'done'
    },
  })
  await usage.track('first_scan')
  await usage.track('share_tapped')
  online = true
  net.length = 0
  await make().flush()
  await make().flush()
  assert.deepEqual(names(net), ['first_scan', 'share_tapped'])
})

test('switching off deletes what was sent, forgets the id, and nothing more goes out', async () => {
  const { usage, make, net, seen, disk } = setup({ answers: [true] })
  await usage.track('first_scan')
  net.length = 0
  await usage.setOn(false)
  for (const [event, week] of EVERY) await usage.track(event, week)
  await make().trackBought([bought(5000)])
  await make().flush()
  assert.deepEqual(names(net), ['erase 1'])
  assert.deepEqual([...disk], [['consent', 'no']], 'no id left on the phone')
  assert.equal(seen.asked, 1)
})

test('offline, the id is kept only until the delete succeeds on a later open', async () => {
  let online = true
  const { usage, make, net, disk } = setup({ answers: [true], erase: () => online, send: () => 'later' })
  await usage.track('first_scan')
  online = false
  net.length = 0
  await usage.setOn(false)
  assert.equal(disk.get('erase'), JSON.stringify(['1'.repeat(32)]))
  assert.equal(disk.has('state'), false, 'what was waiting to be sent is gone')
  await make().flush()
  online = true
  await make().flush()
  await make().flush()
  assert.deepEqual(names(net), ['erase 1', 'erase 1', 'erase 1'])
  assert.deepEqual([...disk], [['consent', 'no']])
})

test('on again is a new id, and the old records are still deleted', async () => {
  let online = false
  const { usage, net, disk } = setup({ answers: [true], erase: () => online })
  await usage.track('first_scan')
  await usage.setOn(false)
  await usage.setOn(true)
  net.length = 0
  online = true
  await usage.track('share_tapped')
  assert.deepEqual(names(net), ['erase 1', 'share_tapped'])
  assert.equal(net[1].id, '2'.repeat(32))
  assert.equal(disk.has('erase'), false)
})

test('a record still on its way when counts go off is deleted after it arrives', async () => {
  let arrive
  const { usage, net, disk } = setup({ answers: [true], send: () => new Promise((r) => (arrive = r)) })
  const scan = usage.track('first_scan')
  for (let i = 0; i < 50 && !arrive; i++) await new Promise((r) => setImmediate(r))
  assert.ok(arrive, 'the scan was sent')
  const off = usage.setOn(false)
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(names(net), ['first_scan'], 'the delete waits')
  arrive('done')
  await Promise.all([scan, off])
  assert.deepEqual(names(net), ['first_scan', 'erase 1'])
  assert.deepEqual([...disk], [['consent', 'no']])
})
