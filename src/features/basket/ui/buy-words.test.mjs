// No screen may invite a buy where buying is refused or not yet checked, and no reminder is booked there.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { buyWords, reminderAction } from '../util/buy-gate.ts'

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')
const REFUSED = { state: 'refused', reason: 'Buying is not available in your country.' }
const UNKNOWN = { state: 'unknown' }
const ALLOWED = { state: 'allowed' }
// Every sentence a gate can produce, with sample arguments.
const said = (gate) =>
  Object.values(buyWords(gate)).flatMap((v) => {
    const out = typeof v === 'function' ? v(v.name === 'closedStrip' || v.name === 'assetLabel' ? true : 'Friday', 'Friday') : v
    return out && typeof out === 'object' ? Object.values(out) : [out]
  })
const INVITES = /buy a little|you can buy|you buy|it is bought|approve|for the basket|basket open now|in the basket|basket that opens|next basket|this friday's basket|open this week's basket|approved basket|your basket|each friday|cheapest to buy|offered here/i

test('refused and not yet checked say nothing that invites a buy or promises one', () => {
  for (const gate of [REFUSED, UNKNOWN])
    for (const line of said(gate)) assert.doesNotMatch(String(line ?? ''), INVITES, gate.state)
  // The test can fail: the allowed words do invite.
  assert.ok(said(ALLOWED).filter((l) => INVITES.test(String(l ?? ''))).length > 15)
  assert.equal(buyWords(REFUSED).closedStrip(true), '')
  assert.equal(buyWords(ALLOWED).closedStrip(false), '')
})

test('no screen writes an inviting sentence of its own: they come from buyWords', () => {
  const own = /Buy a little of what|You can buy it|you buy a little|It is bought|approve a basket|This Friday(&apos;|')s basket|split across your companies|Counts (in|toward) the basket|first approved basket|Open this week's basket|next basket opens|basket that opens|Set up your basket|from its page|added to this Friday|Each Friday basket is bought/i
  const files = fs.readdirSync(SRC, { recursive: true }).filter((f) => f.endsWith('.tsx'))
  assert.ok(files.length > 30)
  const found = files.flatMap((f) =>
    fs.readFileSync(path.join(SRC, f), 'utf8').split('\n').flatMap((line, i) => (own.test(line) && !line.trim().startsWith('//') ? [`${f}:${i + 1} ${line.trim().slice(0, 80)}`] : [])),
  )
  assert.deepEqual(found, [])
})

test('reminders are booked only on a clear yes, cancelled on a clear no, left alone while unknown', () => {
  assert.deepEqual(
    [reminderAction(ALLOWED, true), reminderAction(ALLOWED, false), reminderAction(REFUSED, true), reminderAction(REFUSED, false), reminderAction(UNKNOWN, true)],
    ['book', 'keep', 'cancel', 'cancel', 'keep'],
  )
  const card = fs.readFileSync(path.join(SRC, 'features/basket/ui/reminder-card.tsx'), 'utf8')
  assert.match(card, /const action = reminderAction\(gate, state === 'on'\)/)
  assert.match(card, /if \(action === 'book'\) void scheduleFridayReminders/)
  assert.match(card, /gate\.state !== 'allowed'\) return null/)
  assert.match(card, /\(\) => gateRef\.current\.state === 'allowed'\)/)
  const layout = fs.readFileSync(path.join(SRC, 'app/_layout.tsx'), 'utf8')
  assert.match(layout, /if \(action === 'cancel'\) void cancelFridayReminders/)
  assert.match(layout, /<ReminderGate \/>/)
  const reminder = fs.readFileSync(path.join(SRC, 'features/basket/ui/friday-reminder.ts'), 'utf8')
  assert.match(reminder, /if \(!perm\.granted \|\| !mayBook\(\)\) return/)
  assert.match(reminder, /body: 'It is Friday\. Open Stockpile to see your week\.'/)
})
