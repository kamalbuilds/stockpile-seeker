import assert from 'node:assert/strict'
import { test } from 'node:test'

import { disk } from './mmkv-double.mjs'
import { diskOrders, diskSpend, legStates, proc, quote, restart, setup, until } from './harness.mjs'

const habit = (assetId, amountCents = 100) => ({ assetId, name: assetId, image: null, amountCents, every: 'week' })
const rejects = (fn, re) => assert.throws(fn, (e) => e instanceof RangeError && re.test(e.message))

test('spend: every change is on disk at once and a restarted app reads the same record back', async () => {
  const { app } = await setup({ habits: [] })
  app.spend.setCountry(' in ')
  app.spend.setBudget(7_000_000)
  app.spend.addHabit(habit('nflx', 250))
  app.spend.addEntry({ assetId: 'aapl', name: 'aapl', image: null, amountCents: 1200, at: 1_700_000_000_000 })
  app.spend.neverBuy('tsla')
  app.spend.skipWeek('2026-12-25')
  const saved = diskSpend()
  assert.equal(saved.country, 'IN')
  assert.equal(saved.budgetMicros, 7_000_000)
  assert.equal(saved.habits[0].amountCents, 250)
  assert.equal(saved.entries[0].at, 1_700_000_000_000)
  assert.deepEqual(saved.never, ['tsla'])
  assert.deepEqual(saved.skippedWeeks, ['2026-12-25'])
  const ctx = { app }
  await restart(ctx)
  assert.deepEqual(ctx.app.spend.getSpend(), app.spend.getSpend())
  assert.deepEqual(ctx.app.spend.getSpend(), saved)
})

test('spend: the weekly budget accepts \$1 to \$100 and nothing outside', async () => {
  const { app } = await setup({ habits: [] })
  for (const bad of [999_999, 100_000_001, 0, -5_000_000, 5_000_000.5, NaN, Infinity]) rejects(() => app.spend.setBudget(bad), /between \$1 and \$100/)
  assert.equal(diskSpend().budgetMicros, 5_000_000, 'a refused budget changes nothing')
  app.spend.setBudget(1_000_000)
  assert.equal(diskSpend().budgetMicros, 1_000_000)
  app.spend.setBudget(100_000_000)
  assert.equal(diskSpend().budgetMicros, 100_000_000)
})

test('spend: an amount is 0.01 to 100,000 in whole cents', async () => {
  const { app } = await setup({ habits: [] })
  for (const bad of [0, -1, 1.5, 10_000_001, NaN]) {
    rejects(() => app.spend.addHabit(habit('nflx', bad)), /between 0\.01 and 100,000/)
    rejects(() => app.spend.addEntry({ assetId: 'nflx', name: 'n', image: null, amountCents: bad }), /between 0\.01 and 100,000/)
  }
  assert.deepEqual(diskSpend().habits, [])
  app.spend.addHabit(habit('nflx', 1))
  app.spend.addHabit(habit('aapl', 10_000_000))
  assert.deepEqual(diskSpend().habits.map((h) => h.amountCents).sort((a, b) => a - b), [1, 10_000_000])
})

test('spend: nothing can be recorded before a currency is chosen, and a currency change needs the old spending cleared', async () => {
  const { app } = await setup({ habits: [['nflx', 100]] })
  assert.equal(diskSpend().currency, 'USD')
  app.spend.setCurrency('USD')
  assert.equal(diskSpend().habits.length, 1, 'choosing the same currency keeps the spending')
  rejects(() => app.spend.setCurrency('EUR'), /Clear your recorded spending to change currency/)
  rejects(() => app.spend.setCurrency('XXX'), /Unknown currency/)
  assert.equal(diskSpend().currency, 'USD')
  assert.equal(diskSpend().habits.length, 1)
  app.spend.setCurrency('EUR', { clear: true })
  assert.deepEqual([diskSpend().currency, diskSpend().habits, diskSpend().entries], ['EUR', [], []])

  disk.clear()
  const fresh = { app: null }
  await restart(fresh)
  rejects(() => fresh.app.spend.addHabit(habit('nflx')), /Choose your spending currency first/)
  rejects(() => fresh.app.spend.addEntry({ assetId: 'nflx', name: 'n', image: null, amountCents: 100 }), /Choose your spending currency first/)
})

test('spend: a country is two letters, upper-cased', async () => {
  const { app } = await setup({ habits: [] })
  for (const bad of ['', 'I', 'IND', 'I1', 'India', '12']) rejects(() => app.spend.setCountry(bad), /Choose a country/)
  assert.equal(diskSpend().country, 'IN')
  app.spend.setCountry('de')
  assert.equal(diskSpend().country, 'DE')
})

test('spend: skip, never and allow are idempotent and only touch what they name', async () => {
  const { app } = await setup({ habits: [] })
  app.spend.skipWeek('2026-12-25')
  app.spend.skipWeek('2026-12-25')
  app.spend.skipWeek('2027-01-01')
  app.spend.unskipWeek('2026-12-25')
  app.spend.unskipWeek('2026-12-25')
  assert.deepEqual(diskSpend().skippedWeeks, ['2027-01-01'])
  app.spend.neverBuy('nflx')
  app.spend.neverBuy('nflx')
  app.spend.neverBuy('aapl')
  app.spend.allowAgain('nflx')
  app.spend.allowAgain('tsla')
  assert.deepEqual(diskSpend().never, ['aapl'])
})

test('spend: removing an entry or habit removes only that one', async () => {
  const { app } = await setup({ habits: [['nflx', 100], ['aapl', 200]] })
  const e1 = app.spend.addEntry({ assetId: 'nflx', name: 'n', image: null, amountCents: 100 })
  const e2 = app.spend.addEntry({ assetId: 'aapl', name: 'a', image: null, amountCents: 300 })
  app.spend.removeEntry(e1.id)
  app.spend.removeHabit(diskSpend().habits.find((h) => h.assetId === 'nflx').id)
  assert.deepEqual(diskSpend().entries.map((e) => e.id), [e2.id])
  assert.deepEqual(diskSpend().habits.map((h) => h.assetId), ['aapl'])
})

test('spend: a damaged record gives a clean default and a partial one is filled in', async () => {
  const ctx = { app: null }
  for (const junk of ['{not json', '', 'null', '[1,2]']) {
    await setup({ habits: [] })
    disk.set('spend:spend', junk)
    await restart(ctx)
    const s = ctx.app.spend.getSpend()
    assert.equal(s.budgetMicros, 5_000_000, 'default budget for: ' + junk)
    assert.deepEqual([s.currency, s.country, s.never, s.habits, s.entries, s.skippedWeeks], [null, null, [], [], [], []])
  }
  await setup({ habits: [] })
  disk.set('spend:spend', JSON.stringify({ budgetMicros: 2_000_000, country: 'IN' }))
  await restart(ctx)
  const s = ctx.app.spend.getSpend()
  assert.deepEqual([s.budgetMicros, s.country, s.habits, s.never], [2_000_000, 'IN', [], []])
})

test('orders: a damaged order record opens as no orders', async () => {
  const ctx = { app: null }
  await setup({ habits: [] })
  disk.set('basket:orders', '{broken')
  await restart(ctx)
  assert.deepEqual(ctx.app.orders.getOrders(), [])
})

const order = (id, week = '2026-12-25') => ({
  id,
  week,
  owner: 'o',
  createdAt: 1,
  legs: [],
})

test('orders: save writes to disk before it returns, replaces an order by id and puts a new one first', async () => {
  const { app } = await setup({ habits: [] })
  app.orders.orderStore.save(order('a'))
  assert.deepEqual(diskOrders().map((o) => o.id), ['a'])
  app.orders.orderStore.save(order('b'))
  app.orders.orderStore.save({ ...order('a'), createdAt: 99 })
  assert.deepEqual(diskOrders().map((o) => [o.id, o.createdAt]), [['b', 1], ['a', 99]])
  assert.deepEqual(app.orders.getOrders(), diskOrders())
})

test('chain.send gives the node the signed transaction as base64 with confirmed preflight', async () => {
  const ctx = await setup()
  ctx.world.killOn((c) => c.name === 'sendTransaction', 'before')
  ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch(() => {})
  await until(() => proc.dead, 'killed')
  const tx = diskOrders()[0].legs[0].tx
  await restart(ctx)
  await ctx.app.orders.chain.send(tx)
  const call = ctx.world.calls.filter((c) => c.name === 'sendTransaction').at(-1)
  assert.equal(call.params[0], tx)
  assert.equal(call.params[1].encoding, 'base64')
  assert.equal(call.params[1].preflightCommitment, 'confirmed')
  assert.equal(ctx.world.sent.at(-1).tx, tx)
})

test('chain.observe reads the block height first, then the status with history search, and reports an unknown signature as no status', async () => {
  const ctx = await setup()
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  const known = diskOrders()[0].legs[0].signature
  const mark = ctx.world.calls.length
  const seen = await ctx.app.orders.chain.observe(known)
  assert.deepEqual(seen, { blockHeight: 1000, status: { err: null, confirmation: 'confirmed' }, searched: true })
  const calls = ctx.world.calls.slice(mark)
  assert.deepEqual(calls.map((c) => c.name), ['getBlockHeight', 'getSlot', 'getSignatureStatuses'])
  assert.equal(calls[0].params[0].commitment, 'confirmed', 'the height is read at confirmed commitment')
  assert.equal(calls[1].params[0].commitment, 'confirmed', 'the slot is read at confirmed commitment, before the status')
  assert.equal(calls[2].params[1].searchTransactionHistory, true)
  assert.deepEqual(calls[2].params[0], [known])
  const unknown = await ctx.app.orders.chain.observe('1'.repeat(88))
  assert.equal(unknown.status, null)
  assert.equal(unknown.searched, true, 'a null status counts as nothing found only because the history search ran and succeeded')
})

test('chain.observe: a node whose answer is behind the slot it just reported has not searched, so no status from it is evidence', async () => {
  const ctx = await setup()
  const sig = '1'.repeat(88)
  ctx.world.statusLag = 1
  assert.deepEqual(await ctx.app.orders.chain.observe(sig), { blockHeight: 1000, status: null, searched: false })
  ctx.world.statusLag = 0
  assert.equal((await ctx.app.orders.chain.observe(sig)).searched, true)
})

test('settleOrder and resumePending share one loop each: a second call gets the same promise, and a call after it ends starts a new one', async () => {
  const ctx = await setup()
  ctx.world.killOn((c) => c.name === 'getSignatureStatuses' && c.n === 1, 'before')
  ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch(() => {})
  await until(() => proc.dead, 'killed')
  const id = diskOrders()[0].id
  await restart(ctx)
  const a = ctx.app.orders.settleOrder(id)
  const b = ctx.app.orders.settleOrder(id)
  assert.equal(a, b)
  await a
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' })
  assert.notEqual(ctx.app.orders.settleOrder(id), a)
  const r1 = ctx.app.orders.resumePending()
  assert.equal(r1, ctx.app.orders.resumePending())
  await r1
  assert.notEqual(ctx.app.orders.resumePending(), r1)
})
