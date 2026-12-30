import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { getMintConfigs, getMultipliers, multiplierAt, parseMint, perShare } from '../lib/multiplier.js'
import { RPC, mint, rpc, stubFetch } from './_stub.mjs'

let stub
afterEach(() => stub?.restore())

const NFLX = { multiplier: '1', newMultiplier: '10', newMultiplierEffectiveTimestamp: 1763337300 }

test('multiplierAt switches to the new multiplier at the effective timestamp', () => {
  const cfg = parseMint(mint(8, NFLX))
  assert.deepEqual(cfg, { decimals: 8, current: 1, next: 10, effectiveAt: 1763337300, auth: null })
  assert.equal(multiplierAt(cfg, 1763337299), 1)
  assert.equal(multiplierAt(cfg, 1763337300), 10)
  assert.equal(multiplierAt(null, 1763337300), null)
})

test('perShare divides raw price by the multiplier and refuses a missing one', () => {
  assert.equal(perShare(646.31, 10), 64.631)
  assert.equal(perShare(646.31, null), null)
  assert.equal(perShare(null, 10), null)
})

test('parseMint: no extension is 1, a bad config or a non-mint is null', () => {
  assert.deepEqual(parseMint(mint(6)), { decimals: 6, current: 1, next: 1, effectiveAt: 0, auth: null })
  assert.equal(parseMint(null), null)
  assert.equal(parseMint({ data: { parsed: { type: 'account', info: {} } } }), null)
  assert.equal(parseMint(mint(8, { ...NFLX, newMultiplier: '0' })), null)
  assert.equal(parseMint(mint(8, { ...NFLX, multiplier: 'abc' })), null)
  assert.equal(parseMint(mint(8, { ...NFLX, newMultiplierEffectiveTimestamp: undefined })), null)
})

test('getMintConfigs batches reads in hundreds and caches', async () => {
  const mints = Array.from({ length: 101 }, (_, i) => 'BatchMint' + String(i).padStart(3, '0'))
  stub = stubFetch([[RPC, rpc(Object.fromEntries(mints.map((m) => [m, mint(8, NFLX)])))]])
  const first = await getMintConfigs(mints)
  assert.equal(stub.calls.length, 2)
  assert.deepEqual(stub.calls.map((c) => JSON.parse(c.init.body).params[0].length).sort(), [1, 100])
  assert.equal(first.get(mints[100]).next, 10)
  await getMintConfigs(mints)
  assert.equal(stub.calls.length, 2, 'second read is served from cache')
})

test('a failed RPC read gives null for that mint, never 1', async () => {
  stub = stubFetch([[RPC, () => ({ status: 429, body: {} })]])
  const m = await getMultipliers(['FailMintA', 'FailMintB'])
  assert.equal(m.get('FailMintA'), null)
  assert.equal(m.get('FailMintB'), null)
  stub.restore()
  stub = stubFetch([[RPC, () => ({ result: { value: [] } })]])
  assert.equal((await getMultipliers(['ShortReply'])).get('ShortReply'), null)
  stub.restore()
  stub = stubFetch([[RPC, () => { throw new Error('socket hang up') }]])
  assert.equal((await getMultipliers(['ThrownMint'])).get('ThrownMint'), null)
})

test('getMultipliers applies the multiplier in force now, and an absent mint is null', async () => {
  const now = Math.floor(Date.now() / 1000)
  stub = stubFetch([
    [RPC, rpc({
      PastSplit: mint(8, { multiplier: '1', newMultiplier: '10', newMultiplierEffectiveTimestamp: now - 1000 }),
      FutureSplit: mint(8, { multiplier: '1', newMultiplier: '10', newMultiplierEffectiveTimestamp: now + 1000 }),
      Plain: mint(6),
    })],
  ])
  const m = await getMultipliers(['PastSplit', 'FutureSplit', 'Plain', 'Absent'])
  assert.equal(m.get('PastSplit'), 10)
  assert.equal(m.get('FutureSplit'), 1)
  assert.equal(m.get('Plain'), 1)
  assert.equal(m.get('Absent'), null)
})
