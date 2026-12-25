import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  adoptSignatures,
  declineMatches,
  broadcast,
  releaseIntents,
  canRetry,
  EXPIRY_MISSES,
  expireLate,
  isPending,
  judge,
  encodeErr,
  EXPIRY_GAP_MS,
  lastBasket,
  lockedAssets,
  onChain,
  OrderError,
  pickMatch,
  RELEASE_AFTER_MS,
  resolveUnknown,
  restartLegs,
  resume,
  retryableLegs,
  settle,
  startOrder,
} from './order.ts'

function memStore() {
  const db = new Map()
  return { all: () => [...db.values()].map((v) => JSON.parse(v)), save: (o) => void db.set(o.id, JSON.stringify(o)) }
}

const leg = (assetId, signature, lastValid, micros = 1_000_000) => ({
  assetId,
  name: assetId,
  symbol: assetId.toUpperCase(),
  mint: 'M' + assetId,
  decimals: 6,
  multiplier: 1,
  micros,
  outAmount: '1000',
  signature,
  lastValidBlockHeight: lastValid,
  tx: 'tx:' + signature + ':' + lastValid,
  status: 'signed',
  misses: 0,
  attempt: 0,
  prevSignatures: [],
  error: null,
  updatedAt: 0,
})
const order = (id, legs, week = '2026-12-25') => ({
  id,
  week,
  owner: 'owner',
  createdAt: Number(id.replace(/\D/g, '')) || 1,
  legs,
})

// A chain that lands a transaction only while its block height is at or under lastValid. Faults are set per signature.
function world() {
  const w = {
    height: 100,
    tick: 0,
    t: 0,
    landed: new Map(),
    sends: [],
    dropSend: new Set(),
    throwSend: new Set(),
    failChain: new Set(),
    stale: new Map(),
    unreadable: false,
    hist: [],
    histDown: false,
  }
  w.chain = {
    async send(tx) {
      const [, sig, lv] = tx.split(':')
      w.sends.push(sig)
      if (w.throwSend.has(sig)) throw new Error('rpc down')
      if (w.dropSend.has(sig)) return
      if (w.height <= Number(lv) && !w.landed.has(sig))
        w.landed.set(sig, { err: w.failChain.has(sig) ? { InstructionError: [0, 'Custom'] } : null })
    },
    async observe(sig) {
      if (w.unreadable) throw new Error('HTTP 429')
      const blockHeight = w.height
      const l = w.landed.get(sig)
      const left = w.stale.get(sig) ?? 0
      if (l && left > 0) {
        w.stale.set(sig, left - 1)
        return { status: null, blockHeight, searched: true }
      }
      return { status: l ? { err: l.err, confirmation: 'confirmed' } : null, blockHeight, searched: true }
    },
    async history() {
      if (w.histDown) throw new Error('HTTP 429')
      return { found: w.hist, unreadable: w.histUnreadable ?? [] }
    },
  }
  w.clock = { now: () => w.t, sleep: async (ms) => void ((w.t += ms), (w.height += w.tick)) }
  return w
}
const fast = (w, timeoutMs = 40_000) => ({ timeoutMs, intervalMs: 1000, clock: w.clock })
const statusOf = (store, id) =>
  Object.fromEntries(
    store
      .all()
      .find((o) => o.id === id)
      .legs.map((l) => [l.assetId, l.status]),
  )

test('the signed legs are in the store before anything is sent', async () => {
  const w = world()
  const store = memStore()
  const seen = []
  const chain = {
    ...w.chain,
    send: (tx) => {
      const sig = tx.split(':')[1]
      seen.push(store.all()[0]?.legs.find((l) => l.signature === sig)?.status)
      return w.chain.send(tx)
    },
  }
  startOrder(store, order('o1', [leg('a', 's1', 150), leg('b', 's2', 150)]))
  await broadcast(store, chain, 'o1', w.clock)
  assert.deepEqual(seen, ['signed', 'signed'])
  await settle(store, w.chain, 'o1', fast(w))
  assert.deepEqual(statusOf(store, 'o1'), { a: 'confirmed', b: 'confirmed' })
})

test('startOrder refuses malformed legs, duplicates, an existing id and a leg already held this week', () => {
  const store = memStore()
  assert.throws(() => startOrder(store, order('o1', [])), OrderError)
  assert.throws(() => startOrder(store, order('o1', [{ ...leg('a', 's1', 150), status: 'sent' }])), OrderError)
  assert.throws(() => startOrder(store, order('o1', [{ ...leg('a', '', 150) }])), OrderError)
  assert.throws(() => startOrder(store, order('o1', [{ ...leg('a', 's1', 0) }])), OrderError)
  assert.throws(() => startOrder(store, order('o1', [leg('a', 's1', 150), leg('a', 's2', 150)])), /same company/)
  assert.deepEqual(store.all(), [])
  startOrder(store, order('o1', [leg('a', 's1', 150)]))
  assert.throws(() => startOrder(store, order('o1', [leg('b', 's3', 150)])), /already exists/)
  assert.throws(() => startOrder(store, order('o2', [leg('a', 's4', 150)])), /already bought or in progress/)
  startOrder(store, order('o3', [leg('a', 's5', 150)], '2027-01-01'))
  assert.deepEqual([...lockedAssets(store.all(), '2026-12-25', 'owner')], ['a'])
})

test('kill between sign and send: the saved signed leg is sent again with the same signature and confirms', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [leg('a', 's1', 150), leg('b', 's2', 150)]))
  await resume(store, w.chain, fast(w))
  assert.deepEqual(w.sends.sort(), ['s1', 's2'])
  assert.deepEqual(statusOf(store, 'o1'), { a: 'confirmed', b: 'confirmed' })
})

test('kill after send but before the leg was marked sent: resume sees it landed and does not buy again', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [leg('a', 's1', 150)]))
  await w.chain.send('tx:s1:150')
  await resume(store, w.chain, fast(w))
  assert.deepEqual(statusOf(store, 'o1'), { a: 'confirmed' })
  assert.equal((await retryableLegs(store, w.chain, 'o1', w.clock)).length, 0)
})

test('a send error never fails a leg: it stays signed with the error until the chain decides', async () => {
  const w = world()
  const store = memStore()
  w.throwSend.add('s1')
  startOrder(store, order('o1', [leg('a', 's1', 150)]))
  await broadcast(store, w.chain, 'o1', w.clock)
  const l = store.all()[0].legs[0]
  assert.equal(l.status, 'signed')
  assert.equal(l.error, 'rpc down')
  assert.equal((await retryableLegs(store, w.chain, 'o1', w.clock)).length, 0)
  w.throwSend.clear()
  await resume(store, w.chain, fast(w))
  assert.equal(store.all()[0].legs[0].status, 'confirmed')
})

test('timeout leaves the leg sent, never failed, and it cannot be retried; a later resume confirms it', async () => {
  const w = world()
  const store = memStore()
  w.dropSend.add('s1')
  startOrder(store, order('o1', [leg('a', 's1', 150)]))
  await broadcast(store, w.chain, 'o1', w.clock)
  await settle(store, w.chain, 'o1', fast(w, 5000))
  assert.equal(statusOf(store, 'o1').a, 'sent')
  assert.deepEqual(await retryableLegs(store, w.chain, 'o1', w.clock), [])
  assert.throws(() => restartLegs(store, 'o1', [leg('a', 'n1', 300)]), /already bought or in progress/)
  w.dropSend.clear()
  await resume(store, w.chain, fast(w))
  assert.equal(statusOf(store, 'o1').a, 'confirmed')
})

test(
  'expiry needs ' +
    EXPIRY_MISSES +
    ' clean misses past lastValidBlockHeight, ' +
    EXPIRY_GAP_MS +
    ' ms apart; a read without a history search counts for nothing',
  () => {
    const l = { ...leg('a', 's1', 150), status: 'sent' }
    const miss = { status: null, blockHeight: 151, searched: true }
    const one = judge(l, miss, 1000)
    assert.equal(one.status, 'sent')
    assert.equal(one.misses, 1)
    assert.equal(judge(one, miss, 1000 + EXPIRY_GAP_MS - 1), one)
    assert.equal(judge(one, { status: null, blockHeight: 140, searched: true }, 2000).misses, 0)
    assert.equal(judge(one, miss, 1000 + EXPIRY_GAP_MS).status, 'expired')
    assert.equal(judge(l, { status: null, blockHeight: 150, searched: true }, 1).misses, 0)
    assert.equal(judge(l, { status: null, blockHeight: 999 }, 1), l)
  },
)

test('a leg the wallet sent never expires by itself: the saved limit proves nothing', () => {
  const l = { ...leg('a', 's1', 150), status: 'sent', walletSent: true, tx: '' }
  const miss = { status: null, blockHeight: 9999, searched: true }
  let cur = l
  for (let i = 0; i < 5; i++) cur = judge(cur, miss, 1000 + i * EXPIRY_GAP_MS)
  assert.equal(cur.status, 'sent')
  assert.equal(cur.misses, 0)
})

test('a landed transaction that one stale read hid past its expiry is confirmed, not expired, and never retried', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [leg('a', 's1', 150)]))
  await broadcast(store, w.chain, 'o1', w.clock)
  assert.ok(w.landed.has('s1'))
  w.height = 400
  w.stale.set('s1', 1)
  await settle(store, w.chain, 'o1', fast(w))
  assert.equal(statusOf(store, 'o1').a, 'confirmed')
  assert.deepEqual(await retryableLegs(store, w.chain, 'o1', w.clock), [])
})

test('expired leg that actually landed later is upgraded by the retry check and not offered', async () => {
  const w = world()
  const store = memStore()
  w.dropSend.add('s1')
  startOrder(store, order('o1', [leg('a', 's1', 150)]))
  await broadcast(store, w.chain, 'o1', w.clock)
  w.height = 400
  await settle(store, w.chain, 'o1', fast(w))
  assert.equal(statusOf(store, 'o1').a, 'expired')
  w.landed.set('s1', { err: null })
  assert.deepEqual(await retryableLegs(store, w.chain, 'o1', w.clock), [])
  assert.equal(statusOf(store, 'o1').a, 'confirmed')
})

test('partial success: only the failed and expired legs are offered, the confirmed one is never sent again', async () => {
  const w = world()
  const store = memStore()
  w.failChain.add('sB')
  w.dropSend.add('sC')
  startOrder(store, order('o1', [leg('a', 'sA', 150), leg('b', 'sB', 150), leg('c', 'sC', 150)]))
  await broadcast(store, w.chain, 'o1', w.clock)
  w.height = 400
  await settle(store, w.chain, 'o1', fast(w))
  assert.deepEqual(statusOf(store, 'o1'), { a: 'confirmed', b: 'failed', c: 'expired' })
  const offered = await retryableLegs(store, w.chain, 'o1', w.clock)
  assert.deepEqual(offered.map((l) => l.assetId).sort(), ['b', 'c'])
  assert.throws(() => restartLegs(store, 'o1', [leg('a', 'nA', 600)]), OrderError)
  assert.throws(() => restartLegs(store, 'o1', [leg('b', 'sB', 600)]), /new signature/)
  restartLegs(store, 'o1', [leg('b', 'nB', 600), leg('c', 'nC', 600)])
  const after = store.all()[0].legs
  assert.deepEqual(
    after.map((l) => [l.assetId, l.signature, l.attempt, l.status]),
    [
      ['a', 'sA', 0, 'confirmed'],
      ['b', 'nB', 1, 'signed'],
      ['c', 'nC', 1, 'signed'],
    ],
  )
  assert.deepEqual(after[1].prevSignatures, ['sB'])
  w.height = 400
  await broadcast(store, w.chain, 'o1', w.clock)
  await settle(store, w.chain, 'o1', fast(w))
  assert.deepEqual(statusOf(store, 'o1'), { a: 'confirmed', b: 'confirmed', c: 'confirmed' })
  assert.equal(w.sends.filter((s) => s === 'sA').length, 1)
})

test('a leg held in any order this week cannot be replaced from another order', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [leg('a', 's1', 150)]))
  await broadcast(store, w.chain, 'o1', w.clock)
  w.failChain.add('s2')
  w.height = 100
  startOrder(store, order('o2', [leg('b', 's2', 150)]))
  await broadcast(store, w.chain, 'o2', w.clock)
  await settle(store, w.chain, 'o2', fast(w))
  assert.equal(statusOf(store, 'o2').b, 'failed')
  assert.throws(
    () =>
      restartLegs(
        store,
        'o2',
        [leg('b', 's3', 300)].map((l) => ({ ...l, assetId: 'a' })),
      ),
    OrderError,
  )
  assert.throws(() => startOrder(store, order('o3', [leg('a', 's9', 300)])), /already bought or in progress/)
  restartLegs(store, 'o2', [leg('b', 's3', 300)])
  assert.equal(store.all().find((o) => o.id === 'o2').legs[0].status, 'signed')
})

test('a confirmed leg locks its company for the week in every order, other weeks stay free', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [leg('a', 's1', 150)]))
  await broadcast(store, w.chain, 'o1', w.clock)
  await settle(store, w.chain, 'o1', fast(w))
  assert.equal(statusOf(store, 'o1').a, 'confirmed')
  assert.throws(() => startOrder(store, order('o2', [leg('a', 's2', 150)])), /already bought or in progress/)
  startOrder(store, order('o3', [leg('a', 's3', 150)], '2027-01-01'))
})

const intent = (assetId, lastValid = 150) => ({
  ...leg(assetId, '', lastValid),
  tx: 'unsigned:' + assetId,
  status: 'sent',
})

test('a sign-and-send intent leg holds its company, is never sent or observed, and takes its signature afterwards', async () => {
  const w = world()
  const store = memStore()
  const observed = []
  const chain = { ...w.chain, observe: (s) => (observed.push(s), w.chain.observe(s)) }
  startOrder(store, order('o1', [intent('a'), leg('b', 's2', 150)]))
  assert.throws(() => startOrder(store, order('o2', [leg('a', 's3', 150)])), /already bought or in progress/)
  await resume(store, chain, fast(w))
  assert.deepEqual(w.sends, ['s2'])
  assert.ok(!observed.includes(''))
  assert.deepEqual(statusOf(store, 'o1'), { a: 'sent', b: 'confirmed' })
  assert.deepEqual(await retryableLegs(store, chain, 'o1', w.clock), [])
  assert.throws(() => restartLegs(store, 'o1', [leg('a', 's9', 300)]), /already bought or in progress/)
  await w.chain.send('tx:sA:150')
  adoptSignatures(store, 'o1', [{ assetId: 'a', signature: 'sA' }], w.clock)
  await settle(store, w.chain, 'o1', fast(w))
  assert.deepEqual(statusOf(store, 'o1'), { a: 'confirmed', b: 'confirmed' })
  assert.throws(() => adoptSignatures(store, 'o1', [{ assetId: 'a', signature: '' }]), OrderError)
})

test('an intent leg that failed on chain can be retried with another intent', async () => {
  const w = world()
  const store = memStore()
  w.failChain.add('sA')
  startOrder(store, order('o1', [intent('a')]))
  await w.chain.send('tx:sA:150')
  adoptSignatures(store, 'o1', [{ assetId: 'a', signature: 'sA' }], w.clock)
  await settle(store, w.chain, 'o1', fast(w))
  assert.equal(statusOf(store, 'o1').a, 'failed')
  restartLegs(store, 'o1', [intent('a', 300)])
  const l = store.all()[0].legs[0]
  assert.deepEqual([l.status, l.signature, l.attempt, l.prevSignatures], ['sent', '', 1, ['sA']])
})

test('releasing intents frees a declined leg for retry and never touches a leg that has a signature', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [intent('a'), intent('b'), leg('c', 's3', 150)]))
  releaseIntents(store, 'o1', ['a', 'c'], 'Wallet declined', w.clock)
  assert.deepEqual(statusOf(store, 'o1'), { a: 'failed', b: 'sent', c: 'signed' })
  assert.equal(store.all()[0].legs[0].error, 'Wallet declined')
  assert.deepEqual(
    (await retryableLegs(store, w.chain, 'o1', w.clock)).map((l) => l.assetId),
    ['a'],
  )
  assert.throws(() => restartLegs(store, 'o1', [intent('b', 300)]), /already bought or in progress/)
  restartLegs(store, 'o1', [intent('a', 300)])
  assert.equal(store.all()[0].legs[0].status, 'sent')
})

test('explorer link: only a leg a node has reported on has a page; one that expired unseen, or was never sent, has none', () => {
  const miss = { status: null, blockHeight: 200, searched: true }
  let never = leg('a', 's1', 150)
  for (let i = 0; i < 5; i++) never = judge(never, miss, 1000 + i * EXPIRY_GAP_MS)
  assert.equal(never.status, 'expired')
  assert.equal(onChain(never), false)
  const seenOnce = judge(leg('b', 's2', 150), { status: { err: null, confirmation: 'processed' }, blockHeight: 1 }, 1)
  let dropped = seenOnce
  for (let i = 0; i < 5; i++) dropped = judge(dropped, miss, 1000 + i * EXPIRY_GAP_MS)
  assert.equal(dropped.status, 'expired')
  assert.equal(onChain(dropped), true)
  assert.equal(onChain(judge(leg('c', 's3', 150), { status: { err: null, confirmation: 'confirmed' }, blockHeight: 1 }, 1)), true)
  assert.equal(onChain(judge(leg('d', 's4', 150), { status: { err: { InstructionError: [0, 'Custom'] }, confirmation: 'confirmed' }, blockHeight: 1 }, 1)), true)
  assert.equal(onChain(leg('e', 's5', 150)), false)
  assert.equal(onChain({ ...leg('f', '', 150), status: 'failed' }), false)
})

test('judge: confirmed and failed are final, processed counts as sent, an on-chain error fails, failed and expired can retry', () => {
  const done = { ...leg('a', 's1', 150), status: 'confirmed' }
  assert.equal(judge(done, { status: null, blockHeight: 999 }, 1), done)
  const failed = { ...leg('a', 's1', 150), status: 'failed' }
  assert.equal(judge(failed, { status: { err: null, confirmation: 'confirmed' }, blockHeight: 1 }, 1), failed)
  assert.equal(
    judge(leg('a', 's1', 150), { status: { err: null, confirmation: 'processed' }, blockHeight: 1 }, 1).status,
    'sent',
  )
  const exp = { ...leg('a', 's1', 150), status: 'expired', misses: 2 }
  assert.equal(judge(exp, { status: { err: null, confirmation: 'processed' }, blockHeight: 400 }, 1).status, 'sent')
  assert.equal(
    judge(exp, { status: { err: null, confirmation: 'finalized' }, blockHeight: 400 }, 1).status,
    'confirmed',
  )
  assert.match(
    judge(leg('a', 's1', 150), { status: { err: { x: 1 }, confirmation: 'confirmed' }, blockHeight: 1 }, 1).error,
    /^The network rejected this purchase\. No stock was bought, only the network fee was paid\.$/,
  )
  for (const s of ['signed', 'sent', 'confirmed']) assert.equal(canRetry({ ...leg('a', 's', 1), status: s }), false, s)
  for (const s of ['failed', 'expired']) assert.equal(canRetry({ ...leg('a', 's', 1), status: s }), true, s)
  for (const s of ['signed', 'sent']) assert.equal(isPending({ ...leg('a', 's', 1), status: s }), true, s)
})

test('lastBasket is the confirmed legs of the newest order that bought something', () => {
  const o1 = order('o1', [{ ...leg('a', 's1', 1), status: 'confirmed' }])
  const o2 = order('o2', [
    { ...leg('b', 's2', 1, 3_000_000), status: 'confirmed' },
    { ...leg('c', 's3', 1), status: 'failed' },
  ])
  const o3 = order('o3', [{ ...leg('d', 's4', 1), status: 'failed' }])
  assert.deepEqual(lastBasket([o1, o2, o3]), [{ assetId: 'b', micros: 3_000_000 }])
  assert.deepEqual(lastBasket([o3]), [])
  assert.deepEqual(lastBasket([]), [])
})

test('lastBasket with an owner repeats only that wallet\'s newest basket', () => {
  const mine = { ...order('o1', [{ ...leg('a', 's1', 1), status: 'confirmed' }]), owner: 'w1', createdAt: 1 }
  const other = { ...order('o2', [{ ...leg('b', 's2', 1, 3_000_000), status: 'confirmed' }]), owner: 'w2', createdAt: 2 }
  assert.deepEqual(lastBasket([mine, other], 'w1'), [{ assetId: 'a', micros: lastBasket([mine], 'w1')[0].micros }])
  assert.deepEqual(lastBasket([mine, other], 'w3'), [])
})

test('A1: an on-chain error full of BigInt is recorded as failed, not lost', () => {
  const l = { ...leg('a', 's1', 150), status: 'sent' }
  const err = { InstructionError: [3n, { Custom: 6001n }] }
  const next = judge(l, { status: { err, confirmation: 'confirmed' }, blockHeight: 1 }, 1)
  assert.equal(next.status, 'failed')
  assert.match(next.error, /^The network rejected this purchase/)
  assert.match(next.rejection, /6001/)
  assert.equal(encodeErr(err), '{"InstructionError":["3",{"Custom":"6001"}]}')
})

test('A3: an error seen only at processed is not final', () => {
  const l = { ...leg('a', 's1', 150), status: 'sent' }
  assert.equal(judge(l, { status: { err: { x: 1 }, confirmation: 'processed' }, blockHeight: 1 }, 1).status, 'sent')
})

async function expiredOrder() {
  const w = world()
  const store = memStore()
  w.dropSend.add('s1')
  startOrder(store, order('o1', [leg('a', 's1', 150)]))
  await broadcast(store, w.chain, 'o1', w.clock)
  w.height = 400
  await settle(store, w.chain, 'o1', fast(w))
  assert.equal(statusOf(store, 'o1').a, 'expired')
  return { w, store }
}

test('A4: a retry is not offered when the chain could not be read, and the leg stays as it was', async () => {
  const { w, store } = await expiredOrder()
  w.landed.set('s1', { err: null })
  w.unreadable = true
  await assert.rejects(() => retryableLegs(store, w.chain, 'o1', w.clock), /Could not check the network/)
  assert.equal(statusOf(store, 'o1').a, 'expired')
  w.unreadable = false
  assert.deepEqual(await retryableLegs(store, w.chain, 'o1', w.clock), [])
  assert.equal(statusOf(store, 'o1').a, 'confirmed')
})

test('a retry is offered only when this read was clean and searched history', async () => {
  const { w, store } = await expiredOrder()
  const blind = { ...w.chain, observe: async () => ({ status: null, blockHeight: 400 }) }
  await assert.rejects(() => retryableLegs(store, blind, 'o1', w.clock), /Could not check the network/)
  assert.equal(statusOf(store, 'o1').a, 'expired')
  assert.deepEqual(
    (await retryableLegs(store, w.chain, 'o1', w.clock)).map((l) => l.assetId),
    ['a'],
  )
})

test('A9: two poll loops reading one stale moment do not expire a landed leg', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [leg('a', 's1', 150)]))
  await broadcast(store, w.chain, 'o1', w.clock)
  w.height = 400
  const stale = {
    ...w.chain,
    observe: async (s) => (w.t === 0 ? { status: null, blockHeight: 400, searched: true } : w.chain.observe(s)),
  }
  const [x, y] = [settle(store, stale, 'o1', fast(w)), settle(store, stale, 'o1', fast(w))]
  assert.equal(x, y)
  await Promise.all([x, y])
  assert.equal(statusOf(store, 'o1').a, 'confirmed')
})

test('A16: an old order is not retryable once a newer order holds this week', async () => {
  const { w, store } = await expiredOrder()
  startOrder(store, order('o2', [leg('c', 's9', 900)]))
  assert.deepEqual(await retryableLegs(store, w.chain, 'o1', w.clock), [])
  assert.throws(() => restartLegs(store, 'o1', [leg('a', 'n1', 900)]), /Another order/)
})

test('A12: signatures become the signature of an intent leg only, any other signature is kept in the leg history, a leg that does not exist throws', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [intent('a'), leg('b', 's2', 150)]))
  adoptSignatures(store, 'o1', [{ assetId: 'b', signature: 'x' }], w.clock)
  assert.deepEqual([store.all()[0].legs[1].signature, store.all()[0].legs[1].prevSignatures], ['s2', ['x']])
  assert.throws(() => adoptSignatures(store, 'o1', [{ assetId: 'zz', signature: 'x' }], w.clock), OrderError)
  adoptSignatures(store, 'o1', [{ assetId: 'a', signature: 'sA' }], w.clock)
  const a = store.all()[0].legs[0]
  assert.deepEqual([a.signature, a.tx, a.walletSent], ['sA', '', true])
  adoptSignatures(store, 'o1', [{ assetId: 'a', signature: 'sB' }], w.clock)
  assert.deepEqual([store.all()[0].legs[0].signature, store.all()[0].legs[0].prevSignatures], ['sA', ['sB']])
  assert.equal(store.all()[0].legs[1].signature, 's2')
})

test('a skipped leg is saved with its reason, holds nothing, and is never sent or observed', async () => {
  const w = world()
  const store = memStore()
  const skipped = { ...leg('c', '', 0, 0), tx: '', status: 'failed', error: 'No route for this stock right now' }
  const seen = []
  const chain = { ...w.chain, observe: (s) => (seen.push(s), w.chain.observe(s)) }
  startOrder(store, order('o1', [leg('a', 's1', 150), skipped]))
  assert.deepEqual([...lockedAssets(store.all(), '2026-12-25', 'owner')], ['a'])
  await resume(store, chain, fast(w))
  assert.deepEqual(w.sends, ['s1'])
  assert.deepEqual(
    seen.filter((s) => s === ''),
    [],
  )
  assert.deepEqual(statusOf(store, 'o1'), { a: 'confirmed', c: 'failed' })
  assert.equal(store.all()[0].legs[1].error, 'No route for this stock right now')
  assert.throws(() => startOrder(store, order('o2', [{ ...skipped, error: null }])), OrderError)
  assert.deepEqual(
    (await retryableLegs(store, w.chain, 'o1', w.clock)).map((l) => l.assetId),
    ['c'],
  )
})

test('a signed leg that passed its limit before it was sent is saved expired and is never sent', async () => {
  const w = world()
  const store = memStore()
  startOrder(
    store,
    order('o1', [{ ...leg('a', 's1', 150), status: 'expired', error: 'Approval took too long' }, leg('b', 's2', 150)]),
  )
  await resume(store, w.chain, fast(w))
  assert.deepEqual(w.sends, ['s2'])
})

const unknownLeg = (startedAt) => ({ ...intent('a'), startedAt })

test('unknown leg: one matching purchase in the wallet history is adopted', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [unknownLeg(0)]))
  w.hist = ['sFound']
  assert.equal(await resolveUnknown(store, w.chain, 'o1', 'a', false, w.clock), 'adopted')
  const l = store.all()[0].legs[0]
  assert.deepEqual([l.signature, l.walletSent], ['sFound', true])
})

test('unknown leg: two candidates are never guessed, and signatures already in an order are ignored', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [unknownLeg(0), leg('b', 'sB', 150)]))
  w.hist = ['x1', 'x2']
  assert.equal(await resolveUnknown(store, w.chain, 'o1', 'a', false, w.clock), 'ambiguous')
  w.hist = ['sB', 'x2']
  assert.equal(await resolveUnknown(store, w.chain, 'o1', 'a', false, w.clock), 'adopted')
  assert.equal(store.all()[0].legs[0].signature, 'x2')
})

test('unknown leg: matches the person declined are never offered again, also after the leg is released and retried', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [unknownLeg(0)]))
  w.hist = ['x1', 'x2']
  assert.equal(await resolveUnknown(store, w.chain, 'o1', 'a', false, w.clock), 'ambiguous')
  declineMatches(store, 'o1', 'a', w.clock)
  w.t = RELEASE_AFTER_MS
  assert.equal(await resolveUnknown(store, w.chain, 'o1', 'a', true, w.clock), 'released')
  restartLegs(store, 'o1', [unknownLeg(w.t)])
  const l = store.all()[0].legs[0]
  assert.deepEqual([l.declined, l.released], [['x1', 'x2'], true])
  assert.equal(await resolveUnknown(store, w.chain, 'o1', 'a', false, w.clock), 'waiting')
})

test('retry: a leg that failed on chain, or expired on a wallet that only signs, may take the token the company has today, and keeps its earlier mint and signature on record', async () => {
  const w = world()
  const store = memStore()
  w.failChain.add('sB')
  w.dropSend.add('sC')
  startOrder(store, order('o1', [leg('a', 'sA', 150), leg('b', 'sB', 150), leg('c', 'sC', 150)]))
  await broadcast(store, w.chain, 'o1', w.clock)
  w.height = 400
  await settle(store, w.chain, 'o1', fast(w))
  assert.deepEqual(statusOf(store, 'o1'), { a: 'confirmed', b: 'failed', c: 'expired' })
  restartLegs(store, 'o1', [{ ...leg('b', 'nB', 600), mint: 'Mnew' }, { ...leg('c', 'nC', 600), mint: 'Mnew' }])
  const [, b, c] = store.all()[0].legs
  assert.deepEqual([b.mint, b.prevMints, b.prevSignatures, !!b.handed], ['Mnew', ['Mb'], ['sB'], false])
  assert.deepEqual([c.mint, c.prevMints, c.prevSignatures], ['Mnew', ['Mc'], ['sC']])
})

test('retry: a leg the wallet sent itself never takes another token after it failed on chain, and the same token still retries', async () => {
  const w = world()
  const store = memStore()
  w.failChain.add('sA')
  startOrder(store, order('o1', [leg('a', 'sA', 150)]))
  await broadcast(store, w.chain, 'o1', w.clock)
  await settle(store, w.chain, 'o1', fast(w, 5000))
  assert.equal(statusOf(store, 'o1').a, 'failed')
  const saved = store.all()[0]
  store.save({ ...saved, legs: [{ ...saved.legs[0], walletSent: true }] })
  assert.throws(() => restartLegs(store, 'o1', [{ ...leg('a', 'nA', 600), mint: 'Mnew' }]), /different token/)
  assert.deepEqual(store.all()[0].legs[0].prevMints ?? [], [])
  restartLegs(store, 'o1', [leg('a', 'nA', 600)])
  assert.deepEqual([store.all()[0].legs[0].mint, store.all()[0].legs[0].handed], ['Ma', true])
})

test('retry: a released sign-and-send leg that may still land is bought again only on the same token', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [unknownLeg(0)]))
  w.t = RELEASE_AFTER_MS
  assert.equal(await resolveUnknown(store, w.chain, 'o1', 'a', true, w.clock), 'released')
  assert.throws(() => restartLegs(store, 'o1', [{ ...unknownLeg(w.t), mint: 'Mnew' }]), /different token/)
  restartLegs(store, 'o1', [unknownLeg(w.t)])
  assert.equal(store.all()[0].legs[0].mint, 'Ma')
})

test('unknown leg: a purchase this leg declined is offered, never adopted, for another leg, and one another leg already holds is never taken by two', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [unknownLeg(0)], '2026-12-18'))
  w.hist = ['x1', 'x2']
  assert.equal(await resolveUnknown(store, w.chain, 'o1', 'a', false, w.clock), 'ambiguous')
  declineMatches(store, 'o1', 'a', w.clock)
  startOrder(store, order('o2', [{ ...unknownLeg(0), assetId: 'b', mint: 'Mb' }], '2026-12-25'))
  w.hist = ['x1']
  assert.equal(await resolveUnknown(store, w.chain, 'o2', 'b', false, w.clock), 'ambiguous')
  assert.deepEqual(store.all().find((o) => o.id === 'o2').legs[0].candidates, ['x1'])
  assert.equal(store.all().find((o) => o.id === 'o2').legs[0].signature, '')
  pickMatch(store, 'o2', 'b', 'x1')
  assert.equal(store.all().find((o) => o.id === 'o2').legs[0].signature, 'x1')
  assert.equal(await resolveUnknown(store, w.chain, 'o1', 'a', false, w.clock), 'waiting', 'the leg that declined it is not offered it again')
})

test('unknown leg: a possible match that another leg took meanwhile cannot be chosen', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [unknownLeg(0)], '2026-12-18'))
  w.hist = ['x1', 'x2']
  assert.equal(await resolveUnknown(store, w.chain, 'o1', 'a', false, w.clock), 'ambiguous')
  startOrder(store, order('o2', [leg('b', 'x1', 150)], '2026-12-25'))
  assert.throws(() => pickMatch(store, 'o1', 'a', 'x1'), /Another purchase already has that transaction/)
  pickMatch(store, 'o1', 'a', 'x2')
  assert.equal(store.all()[0].legs[0].signature, 'x2')
})

test('unknown leg: a leg with possible matches whose own signature then shows on chain keeps no matches', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [unknownLeg(0)]))
  const o = store.all()[0]
  store.save({ ...o, legs: [{ ...o.legs[0], signature: 'sW', walletSent: true, candidates: ['x1', 'x2'] }] })
  w.landed.set('sW', { err: null })
  assert.equal(await resolveUnknown(store, w.chain, 'o1', 'a', false, w.clock), 'adopted')
  const l = store.all()[0].legs[0]
  assert.deepEqual([l.status, l.candidates], ['confirmed', undefined])
})

test('unknown leg: nothing found waits 600000 ms, then needs the user, then releases', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [unknownLeg(1000)]))
  w.t = 1000 + 600_000 - 1
  assert.equal(await resolveUnknown(store, w.chain, 'o1', 'a', true, w.clock), 'waiting')
  assert.equal(statusOf(store, 'o1').a, 'sent')
  w.t = 1000 + 600_000
  assert.equal(await resolveUnknown(store, w.chain, 'o1', 'a', false, w.clock), 'needs-confirmation')
  assert.equal(statusOf(store, 'o1').a, 'sent')
  assert.equal(await resolveUnknown(store, w.chain, 'o1', 'a', true, w.clock), 'released')
  assert.equal(statusOf(store, 'o1').a, 'failed')
})

test('unknown leg: a failed history read keeps the lock, whatever the user says', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [unknownLeg(0)]))
  w.t = RELEASE_AFTER_MS * 2
  w.histDown = true
  await assert.rejects(() => resolveUnknown(store, w.chain, 'o1', 'a', true, w.clock), /Could not check the network/)
  assert.equal(statusOf(store, 'o1').a, 'sent')
  await assert.rejects(() => resolveUnknown(store, w.chain, 'o1', 'b', true, w.clock), OrderError)
})

test('expireLate: a signed leg past its limit is recorded expired with its reason and never sent; a leg inside its limit and a wallet-sent leg are left alone', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [leg('a', 's1', 150), leg('b', 's2', 400), intent('c', 100)]))
  expireLate(store, 'o1', 200, w.clock)
  assert.deepEqual(statusOf(store, 'o1'), { a: 'expired', b: 'signed', c: 'sent' })
  assert.match(store.all()[0].legs[0].error, /Not sent/)
  await resume(store, w.chain, fast(w))
  assert.ok(!w.sends.includes('s1'), 'the expired leg was sent')
  assert.ok(w.sends.includes('s2'))
})

test('resume: a sign-and-send leg killed before its signature was saved is adopted from the wallet history and confirmed', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [{ ...intent('a'), startedAt: 0 }]))
  w.hist = ['sFound']
  w.landed.set('sFound', { err: null })
  await resume(store, w.chain, fast(w))
  const l = store.all()[0].legs[0]
  assert.deepEqual([l.signature, l.status], ['sFound', 'confirmed'])
})

test('resume: nothing found in the history leaves the intent leg holding its company', async () => {
  const w = world()
  const store = memStore()
  startOrder(store, order('o1', [{ ...intent('a'), startedAt: 0 }]))
  await resume(store, w.chain, fast(w))
  assert.deepEqual(statusOf(store, 'o1'), { a: 'sent' })
  assert.throws(() => startOrder(store, order('o2', [leg('a', 's3', 150)])), /already bought or in progress/)
})

function rng(seed) {
  let a = seed
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

test('random runs of kills, drops, errors, stale reads and retries never land two buys for one asset in a week', async () => {
  const rand = rng(99)
  let retried = 0
  let offeredTotal = 0
  for (let run = 0; run < 400; run++) {
    const w = world()
    w.tick = rand() < 0.5 ? 0 : 25
    const store = memStore()
    const fault = (sig) => {
      if (rand() < 0.2) w.dropSend.add(sig)
      if (rand() < 0.15) w.throwSend.add(sig)
      if (rand() < 0.15) w.failChain.add(sig)
      if (rand() < 0.3) w.stale.set(sig, 1)
    }
    const n = 1 + Math.floor(rand() * 4)
    const legs = Array.from({ length: n }, (_, i) => {
      const sig = 'r' + run + 'a' + i
      fault(sig)
      return leg('x' + i, sig, w.height + 1 + Math.floor(rand() * 30))
    })
    startOrder(store, order('o' + run, legs))
    let k = 0
    for (let step = 0; step < 14; step++) {
      const action = rand()
      if (action < 0.25) w.height += Math.floor(rand() * 60)
      if (action < 0.6) {
        if (rand() < 0.3) for (const s of [...w.dropSend]) if (rand() < 0.5) w.dropSend.delete(s)
        await resume(store, w.chain, fast(w, Math.floor(rand() * 6000)))
      } else {
        const offered = await retryableLegs(store, w.chain, 'o' + run, w.clock)
        for (const l of offered) {
          offeredTotal++
          const landed = w.landed.get(l.signature)
          assert.ok(
            w.height > l.lastValidBlockHeight || (landed && landed.err),
            'offered a leg that can still land: ' + l.signature,
          )
        }
        if (offered.length) {
          const fresh = offered.map((l) => {
            const sig = 'r' + run + 'n' + k++
            fault(sig)
            return leg(l.assetId, sig, w.height + 30 + Math.floor(rand() * 120))
          })
          restartLegs(store, 'o' + run, fresh)
          retried += fresh.length
          await broadcast(store, w.chain, 'o' + run, w.clock)
          await settle(store, w.chain, 'o' + run, fast(w, 3000))
        }
      }
      const o = store.all()[0]
      for (const l of o.legs) {
        const sigs = [...l.prevSignatures, l.signature]
        const ok = sigs.filter((s) => w.landed.has(s) && w.landed.get(s).err === null)
        assert.ok(ok.length <= 1, 'double buy of ' + l.assetId + ' in run ' + run)
        if (l.status === 'confirmed') assert.equal(w.landed.get(l.signature)?.err, null)
        if (l.status === 'expired')
          assert.ok(
            !w.landed.has(l.signature) || w.landed.get(l.signature).err !== null || false,
            'expired but landed OK',
          )
        if (l.status === 'failed') assert.ok(w.landed.get(l.signature)?.err)
      }
    }
  }
  assert.ok(retried > 100 && offeredTotal > 100, 'scenario reached retries: ' + retried + ' ' + offeredTotal)
})

test('retry: one failed read of the chain, even when every later read works, refuses and offers nothing', async () => {
  const { w, store } = await expiredOrder()
  let reads = 0
  const glitch = { ...w.chain, observe: (sig) => (++reads === 1 ? Promise.reject(new Error('HTTP 429')) : w.chain.observe(sig)) }
  await assert.rejects(() => retryableLegs(store, glitch, 'o1', w.clock), /Could not check the network/)
  assert.deepEqual((await retryableLegs(store, w.chain, 'o1', w.clock)).map((l) => l.assetId), ['a'])
})

test('a failed leg is not retried from its own order while a restarted leg of an older order holds the company', async () => {
  const w = world()
  const store = memStore()
  w.failChain.add('s1')
  w.failChain.add('s2')
  startOrder(store, order('o1', [leg('a', 's1', 150)]))
  await broadcast(store, w.chain, 'o1', w.clock)
  await settle(store, w.chain, 'o1', fast(w))
  startOrder(store, order('o2', [leg('a', 's2', 150)]))
  await broadcast(store, w.chain, 'o2', w.clock)
  await settle(store, w.chain, 'o2', fast(w))
  assert.deepEqual([statusOf(store, 'o1').a, statusOf(store, 'o2').a], ['failed', 'failed'])
  assert.deepEqual((await retryableLegs(store, w.chain, 'o2', w.clock)).map((l) => l.assetId), ['a'])
  restartLegs(store, 'o1', [leg('a', 's3', 300)])
  assert.deepEqual(await retryableLegs(store, w.chain, 'o2', w.clock), [])
  assert.equal(statusOf(store, 'o1').a, 'signed')
})

test('an expired leg that landed late is found on every open, also once its order is older than the week-long re-read', async () => {
  const { w, store } = await expiredOrder()
  w.landed.set('s1', { err: null })
  w.t = 8 * 86_400_000
  await resume(store, w.chain, fast(w))
  assert.equal(statusOf(store, 'o1').a, 'confirmed')
})

test('an expired leg whose signature now shows at processed is not offered for a retry', async () => {
  const { w, store } = await expiredOrder()
  const processed = { ...w.chain, observe: async () => ({ status: { err: null, confirmation: 'processed' }, blockHeight: 400, searched: true }) }
  assert.deepEqual(await retryableLegs(store, processed, 'o1', w.clock), [])
  assert.notEqual(statusOf(store, 'o1').a, 'failed')
})
