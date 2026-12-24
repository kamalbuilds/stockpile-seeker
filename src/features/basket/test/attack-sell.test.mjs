// Ruling 6.15 and 7 on the sell side: each test drives the real sell modules against the fake chain and the fake Jupiter.
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { diskOrders, proc, restart, setup, SRC, until } from './harness.mjs'
import { disk } from './mmkv-double.mjs'

const STOCK_RAW = 200_000_000n
const REF = { assetId: null, name: 'Apple', symbol: 'AAPLx', price: null }
const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const sells = () => JSON.parse(disk.get('sells:orders') ?? '[]')
const states = () => sells().flatMap((o) => o.legs.map((l) => l.status))

async function sellCtx(opts = {}) {
  const ctx = await setup({
    ...opts,
    worldTweaks: (w) => {
      w.hold[w.mintOf('aapl')] = STOCK_RAW
      opts.worldTweaks?.(w)
    },
  })
  const mint = ctx.world.mintOf('aapl')
  const owner = ctx.wallet.account.address
  const mods = async () => {
    const [sell, store] = await Promise.all([load(ctx, 'features/sell/util/sell.ts'), load(ctx, 'features/sell/data-access/sell-orders.ts')])
    return { sell, store }
  }
  const half = async (wallet = ctx.wallet) => (await mods()).sell.quoteSale(owner, mint, REF, { kind: 'percent', percent: 50 }, wallet)
  return { ctx, mint, owner, mods, half }
}

// The node answers one method with an error, so that part of the chain cannot be read.
function breakMethod(method) {
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    if (init?.body && JSON.parse(init.body).method === method) return new Response('down', { status: 503 })
    return real(url, init)
  }
}

test('6.15: a whole sale from the real modules: quoted, signed once, sent once, confirmed, balances moved', async () => {
  const { ctx, mint, mods, half } = await sellCtx()
  const { sell, store } = await mods()
  const q = await half()
  const usdc0 = ctx.world.usdc
  const order = await sell.sellToken(q, ctx.wallet)
  const done = await store.settleSell(order.id)
  assert.deepEqual(done.legs.map((l) => l.status), ['confirmed'])
  assert.equal(ctx.world.hold[mint], STOCK_RAW / 2n)
  assert.ok(ctx.world.usdc > usdc0, 'dollars arrived')
  assert.equal(ctx.world.sent.length, 1)
  assert.equal(ctx.wallet.calls.sign.length, 1)
  assert.deepEqual(states(), ['confirmed'])
})

test('6.13 sale: a wallet that is not on mainnet is refused before it is asked', async () => {
  const { ctx, mods, half } = await sellCtx()
  const { sell } = await mods()
  for (const chain of ['solana:devnet', undefined]) {
    const wallet = { ...ctx.wallet, chain }
    await assert.rejects(half(wallet), /not on Solana mainnet/)
  }
  const q = await half()
  await assert.rejects(sell.sellToken(q, { ...ctx.wallet, chain: undefined }), /not on Solana mainnet/)
  assert.equal(ctx.wallet.calls.sign.length, 0)
  assert.deepEqual(sells(), [])
})

test('6.15: the sale is on disk before the wallet opens, and a decline releases it with the reason', async () => {
  let seen
  const { ctx, mods, half } = await sellCtx({
    wallet: { behaviour: () => ((seen = sells()), 'decline') },
  })
  const { sell } = await mods()
  await assert.rejects(sell.sellToken(await half(), ctx.wallet))
  assert.equal(seen.length, 1, 'one record existed while the wallet was open')
  assert.deepEqual([seen[0].legs[0].status, seen[0].legs[0].signature], ['sent', ''])
  assert.deepEqual(states(), ['failed'])
  assert.match(sells()[0].legs[0].error, /Nothing was signed/)
  ctx.wallet.behaviour = () => 'sign'
  const again = await sell.sellToken(await half(), ctx.wallet)
  assert.ok(again.id)
})

test('6.15: the app killed while the wallet is open leaves nothing sold, and the next open releases the record', async () => {
  const { ctx, mint, mods, half } = await sellCtx({ wallet: { behaviour: () => 'hang' } })
  const { sell } = await mods()
  sell.sellToken(await half(), ctx.wallet).catch(() => undefined)
  await until(() => ctx.wallet.calls.sign.length === 1, 'wallet open')
  assert.deepEqual(states(), ['sent'])
  await restart(ctx)
  const { store } = await mods()
  await store.resumeSells()
  assert.deepEqual(states(), ['failed'])
  assert.match(sells()[0].legs[0].error, /closed before the wallet signed/)
  assert.equal(ctx.world.sent.length, 0)
  assert.equal(ctx.world.hold[mint], STOCK_RAW)
  ctx.wallet.behaviour = () => 'sign'
  const fresh = (await mods()).sell
  const q = await fresh.quoteSale(ctx.wallet.account.address, mint, REF, { kind: 'percent', percent: 50 }, ctx.wallet)
  const order = await fresh.sellToken(q, ctx.wallet).catch((e) => e)
  assert.ok(order.id, 'the token can be sold again after the release: ' + order)
})

test('6.15: a second sale of the same token is refused while the first is not final, at quote and at sale', async () => {
  const { ctx, mods, half } = await sellCtx({ worldTweaks: (w) => (w.cfg('aapl').fate = 'processed') })
  const { sell, store } = await mods()
  const stale = await half()
  const first = await sell.sellToken(await half(), ctx.wallet)
  await until(() => sells()[0]?.legs[0].status === 'sent', 'sent')
  await assert.rejects(half(), /already in progress/)
  await assert.rejects(sell.sellToken(stale, ctx.wallet), /already in progress|changed since/)
  assert.equal(ctx.world.sent.length, 1)
  assert.equal(ctx.wallet.calls.sign.length, 1)
  assert.ok(first.id && store)
})

test('6.15: a storage error after the sale was sent does not show the sale as failed', async () => {
  const { ctx, mint, mods, half } = await sellCtx()
  const { sell, store } = await mods()
  const q = await half()
  const realSet = disk.set.bind(disk)
  let writes = 0
  disk.set = (k, v) => {
    if (k === 'sells:orders' && ++writes >= 3) throw new Error('disk full')
    return realSet(k, v)
  }
  let order
  try {
    order = await sell.sellToken(q, ctx.wallet)
  } finally {
    disk.set = realSet
  }
  assert.equal(ctx.world.sent.length, 1, 'the sale went out')
  assert.ok(order.id)
  assert.notEqual(sells()[0].legs[0].status, 'failed', 'a sale that was sent is never recorded as failed')
  await store.resumeSells()
  await store.settleSell(order.id)
  assert.deepEqual(states(), ['confirmed'])
  assert.equal(ctx.world.hold[mint], STOCK_RAW / 2n)
})

test('6.15: any change of the balance since the quote refuses the sale, for a part as for All', async () => {
  const { ctx, mint, mods, half } = await sellCtx()
  const { sell } = await mods()
  const q = await half()
  ctx.world.hold[mint] += 1n
  await assert.rejects(sell.sellToken(q, ctx.wallet), /changed since you looked/)
  assert.equal(ctx.wallet.calls.sign.length, 0)
  assert.deepEqual(sells(), [])
})

test('6.15: an expired sale is read from the chain again before the token can be quoted, and an unreadable chain refuses', async () => {
  const { ctx, mods, half } = await sellCtx({ worldTweaks: (w) => (w.cfg('aapl').fate = 'drop') })
  const { sell } = await mods()
  await sell.sellToken(await half(), ctx.wallet)
  const order = sells()[0]
  disk.set('sells:orders', JSON.stringify([{ ...order, legs: order.legs.map((l) => ({ ...l, status: 'expired', misses: 2 })) }]))
  await restart(ctx)
  const again = await (await mods()).sell
  const real = globalThis.fetch
  breakMethod('getSignatureStatuses')
  await assert.rejects(again.quoteSale(ctx.wallet.account.address, ctx.world.mintOf('aapl'), REF, { kind: 'percent', percent: 50 }, ctx.wallet), /Could not check your earlier sale/)
  globalThis.fetch = real
})

test('6.15: an expired sale that landed late is found before the token is quoted again', async () => {
  const { ctx, mint, mods, half } = await sellCtx({ worldTweaks: (w) => (w.cfg('aapl').fate = 'drop') })
  const { sell } = await mods()
  await sell.sellToken(await half(), ctx.wallet)
  const order = sells()[0]
  const sig = order.legs[0].signature
  disk.set('sells:orders', JSON.stringify([{ ...order, legs: order.legs.map((l) => ({ ...l, status: 'expired', misses: 2 })) }]))
  ctx.world.landed.set(sig, { id: 'aapl', err: null, status: 'confirmed', slot: ctx.world.height })
  ctx.world.hold[mint] -= STOCK_RAW / 2n
  await restart(ctx)
  const again = (await mods()).sell
  await again.quoteSale(ctx.wallet.account.address, mint, REF, { kind: 'percent', percent: 50 }, ctx.wallet)
  assert.deepEqual(states(), ['confirmed'], 'the late landing was found, not left expired')
})

test('7 N3 sale: rent that doubled since the review stops the sale with the fee-rise code before the wallet is asked', async () => {
  const { ctx, mods, half } = await sellCtx({ worldTweaks: (w) => (w.noUsdcAta = true) })
  const { sell } = await mods()
  const basket = await load(ctx, 'features/basket/util/buy-basket.ts')
  const q = await half()
  assert.ok(q.rentLamports > 0, 'the review shows rent for the new dollar account')
  ctx.world.rentPerByte = 2 * 6960
  await assert.rejects(sell.sellToken(q, ctx.wallet), (e) => basket.isFeeRise(e) && e.code === 'fees-rose' && e instanceof sell.SaleFeeRise)
  assert.equal(ctx.wallet.calls.sign.length, 0)
  assert.deepEqual(diskOrders(), [])
})
