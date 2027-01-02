import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createUsage } from './usage.ts'

function setup(answer = () => 'done') {
  const disk = new Map()
  const sent = []
  let at = 1000
  const make = () =>
    createUsage({
      newId: () => 'f'.repeat(32),
      now: () => at,
      send: async (p) => (sent.push(p), answer(p)),
      storage: { getString: (k) => disk.get(k), set: (k, v) => void disk.set(k, v) },
    })
  return { disk, make, sent, tick: (t) => (at = t), usage: make() }
}
const names = (sent) => sent.map((p) => (p.week ? `${p.event}.${p.week}` : p.event))

test('each step leaves the phone once, with an id, a name and for a basket its week, and nothing else', async () => {
  const { usage, make, sent } = setup()
  await usage.track('first_scan')
  await usage.track('first_scan')
  await make().track('first_scan')
  await usage.track('basket_bought', '2027-01-08')
  await usage.track('basket_bought', '2027-01-15')
  assert.deepEqual(sent, [
    { event: 'first_scan', id: 'f'.repeat(32) },
    { event: 'basket_bought', id: 'f'.repeat(32), week: '2027-01-08' },
    { event: 'basket_bought', id: 'f'.repeat(32), week: '2027-01-15' },
  ])
})

test('a step that did not get through is kept and sent on a later step, a refused one is not retried', async () => {
  let online = false
  const { usage, sent } = setup((p) => {
    if (!online) throw new Error('offline')
    return p.event === 'share_tapped' ? 'drop' : 'done'
  })
  await usage.track('first_open')
  await usage.track('share_tapped')
  online = true
  sent.length = 0
  await usage.flush()
  await usage.flush()
  assert.deepEqual(names(sent), ['first_open', 'share_tapped'])
})

test('switched off: nothing is sent, what was waiting is forgotten, and the choice survives a restart', async () => {
  let answer = 'later'
  const { usage, make, sent } = setup(() => answer)
  await usage.track('first_open')
  usage.setOff(true)
  sent.length = 0
  answer = 'done'
  await usage.track('first_scan')
  await make().flush()
  await make().trackBought([{ createdAt: 2000, legs: [{ status: 'confirmed' }], week: '2027-01-08' }])
  assert.deepEqual(sent, [])
  assert.equal(make().isOff(), true)
  usage.setOff(false)
  await usage.flush()
  assert.deepEqual(sent, [], 'nothing from before is sent when switched on again')
})

test('a basket counts only with a confirmed purchase, made after this install started counting', async () => {
  const { usage, sent, tick } = setup()
  tick(5000)
  await usage.track('first_open')
  sent.length = 0
  await usage.trackBought([
    { createdAt: 4000, legs: [{ status: 'confirmed' }], week: '2026-12-25' },
    { createdAt: 6000, legs: [{ status: 'sent' }, { status: 'failed' }], week: '2027-01-01' },
    { createdAt: 6000, legs: [{ status: 'failed' }, { status: 'confirmed' }], week: '2027-01-08' },
    { createdAt: 7000, legs: [{ status: 'confirmed' }], week: '2027-01-08' },
  ])
  assert.deepEqual(names(sent), ['basket_bought.2027-01-08'])
})
