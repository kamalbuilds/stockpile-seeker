// What a screen does with the answer. The hook and the reminder module are the app's own, with the libraries that only
// run on a phone replaced by small stand-ins.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { restart, setup, SRC } from './harness.mjs'
import { disk } from './mmkv-double.mjs'

const STUBS = {
  '@nanostores/react': 'export const useStore = (s) => s.get()',
  '@tanstack/react-query': 'export const useQuery = () => ({ isFetching: globalThis.__fetching, refetch: () => undefined })',
  'react-native': "export const Platform = { OS: 'android' }; export const Linking = { openSettings() {} }",
  'expo-notifications': `
    export const AndroidImportance = { DEFAULT: 3 }
    export const SchedulableTriggerInputTypes = { DATE: 'date' }
    export const booked = new Set()
    let n = 0
    export const getPermissionsAsync = async () => ({ granted: true, canAskAgain: true })
    export const requestPermissionsAsync = getPermissionsAsync
    export const setNotificationChannelAsync = async () => undefined
    export const scheduleNotificationAsync = async () => { booked.add('n' + ++n); return 'n' + n }
    export const cancelScheduledNotificationAsync = async (id) => void booked.delete(id)`,
}
const url = (spec) => 'data:text/javascript,' + encodeURIComponent(STUBS[spec])
registerHooks({ resolve: (spec, ctx, next) => (Object.hasOwn(STUBS, spec) ? { shortCircuit: true, url: url(spec) } : next(spec, ctx)) })

const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const ALLOWED = { state: 'allowed' }
const REFUSED = { state: 'refused', reason: 'no' }
const UNKNOWN = { state: 'unknown' }

test('the hook asks about the country on screen, saved or not, and shows a screen only what was answered', async () => {
  const ctx = await setup()
  // A first run: no country saved yet.
  disk.delete('spend:spend')
  await restart(ctx)
  const { useBuyGate } = await load(ctx, 'features/basket/ui/use-buy-gate.ts')
  const { $answers, screenCountry } = await load(ctx, 'features/basket/util/buy-gate.ts')
  const { setCountry } = await load(ctx, 'features/basket/data-access/spend-store.ts')
  assert.deepEqual([screenCountry(null, 'DE'), screenCountry('AE', undefined), screenCountry('AE', null)], ['DE', 'AE', null])

  // Nothing saved, Germany on screen and answered.
  $answers.set({ DE: ALLOWED })
  assert.equal(useBuyGate('DE').state, 'allowed')
  assert.equal(useBuyGate().state, 'refused')

  // Before any answer nothing is allowed: the screen is told it is being asked, and can ask again.
  setCountry('DE')
  $answers.set({})
  globalThis.__fetching = true
  const before = useBuyGate()
  assert.deepEqual([before.state, before.checking, typeof before.again], ['unknown', true, 'function'])
  globalThis.__fetching = false
  assert.equal(useBuyGate().checking, false)

  assert.match(fs.readFileSync(path.join(SRC, 'features/basket/basket-feature-setup.tsx'), 'utf8'), /const gate = useBuyGate\(country\)/)
})

test('only a yes offers anything: the basket button, a retry, a single buy', async () => {
  const ctx = await setup()
  const { basketButton, mayInvite, retryOffered, singleBuyBlocked } = await load(ctx, 'features/basket/util/buy-gate.ts')
  for (const gate of [REFUSED, UNKNOWN]) {
    assert.equal(mayInvite(gate), false, gate.state)
    assert.deepEqual([basketButton(gate, false), basketButton(gate, true), retryOffered(gate, [1]), singleBuyBlocked(gate, null)], [null, null, [], true])
  }
  assert.deepEqual([basketButton(ALLOWED, false), basketButton(ALLOWED, true), retryOffered(ALLOWED, [1]), singleBuyBlocked(ALLOWED, null)], ['review', 'approve', [1], false])
  // The stock page's own refusal blocks even after a yes.
  assert.equal(singleBuyBlocked(ALLOWED, 'blocked'), true)
})

test('setup drops its amount step only on a refusal, and the stock page says the right thing for each answer', async () => {
  const ctx = await setup()
  const { setupSteps, stockVerdict } = await load(ctx, 'features/basket/util/buy-gate.ts')
  assert.deepEqual(setupSteps(UNKNOWN, 'DE', 2), { short: false, step: 2, total: 3 })
  assert.deepEqual(setupSteps(REFUSED, 'DE', 2), { short: true, step: 1, total: 2 })
  assert.deepEqual(setupSteps(REFUSED, null, 0), { short: false, step: 0, total: 3 })
  assert.deepEqual(
    [stockVerdict(REFUSED, null, true), stockVerdict(REFUSED, 'DE', true), stockVerdict(UNKNOWN, 'DE', true), stockVerdict(ALLOWED, 'DE', true), stockVerdict(REFUSED, 'DE', false)],
    ['pick', 'reason', 'check', 'token', 'token'],
  )
})

test('setup is never stuck: a brand is waited for only while brands can be picked', async () => {
  const ctx = await setup()
  const { brandsStepHeld } = await load(ctx, 'features/basket/util/buy-gate.ts')
  assert.deepEqual([brandsStepHeld(0, false), brandsStepHeld(1, false), brandsStepHeld(0, true)], [true, false, false])
  const read = (f) => fs.readFileSync(path.join(SRC, f), 'utf8')
  assert.match(read('features/basket/basket-feature-setup.tsx'), /disabled=\{brandsStepHeld\(spend\.habits\.length, catalog\.isError && !catalog\.data\)\} label="Next: weekly amount"/)
  assert.match(read('features/basket/ui/everyday-picker.tsx'), /catalog\.isError && !catalog\.data\)[\s\S]*The brand list could not be loaded[\s\S]*label="Try again"/)
})

test('no screen reads the allowed state for itself', () => {
  const files = fs.readdirSync(SRC, { recursive: true }).filter((f) => f.endsWith('.tsx'))
  assert.ok(files.length > 30)
  assert.deepEqual(files.filter((f) => /\.state [!=]== 'allowed'/.test(fs.readFileSync(path.join(SRC, f), 'utf8'))), [])
  for (const [file, call] of [
    ['features/basket/ui/open-basket.tsx', /const button = basketButton\(gate, reviewing && !!quoted\)[\s\S]*\{button === null \? null : button === 'approve' && quoted \? \(/],
    ['features/basket/ui/order-receipt.tsx', /const retryOrders = retryOffered\(gate, waiting\)[\s\S]*\{retryOrders\.map\(/],
    ['features/basket/ui/order-receipt.tsx', /waiting\.length > 0 && !mayInvite\(gate\) \? \(\s*gate\.state === 'refused' \? <Notice title="Buying is off"/],
    ['features/basket/ui/open-basket.tsx', /const closed = !mayInvite\(gate\)[\s\S]*enabled: !closed && !skipped && !empty,/],
    ['features/basket/basket-feature-setup.tsx', /const \{ short, step, total \} = setupSteps\(gate, country, at\)[\s\S]*\{short \? \(\s*<InkButton label="Done"/],
    ['features/shelf/ui/buy-panel.tsx', /const blocked = singleBuyBlocked\(gate, liveAsset\.buyRefusal\)[\s\S]*if \(!issuer \|\| \(blocked && !live\)\)/],
  ])
    assert.match(fs.readFileSync(path.join(SRC, file), 'utf8'), call, file)
})

test('reminders: a booking that is no longer allowed is not made, and a refusal cancels every booked one', async () => {
  const ctx = await setup()
  const reminder = await load(ctx, 'features/basket/ui/friday-reminder.ts')
  const { booked } = await import(url('expo-notifications'))
  booked.clear()
  await reminder.enableFridayReminder(new Set(), () => false)
  assert.equal(booked.size, 0)
  await reminder.enableFridayReminder(new Set(), () => true)
  assert.equal(booked.size, 2)
  await reminder.cancelFridayReminders()
  assert.equal(booked.size, 0)
})
