// Third attack on the money path. Each test states what SHOULD happen, so a red test is a hole that still works.
// Names start with the area; the report is .progress/ATTACK-ROUND-3.md. Run: node --test src/features/basket/test/attack-round3.test.mjs
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import * as kit from '@solana/kit'

import { ataOf, clock, diskOrders, kill, legStates, MINT, makeWallet, planOf, proc, quote, RENT, restart, setup, SRC, submit, tick, until, USDC, retry } from './harness.mjs'
import { disk } from './mmkv-double.mjs'

const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const SYSTEM = '11111111111111111111111111111111'
const WSOL = 'So11111111111111111111111111111111111111112'
const SIGN = (max = 10) => ({ max_transactions_per_request: max, features: ['solana:signTransactions'] })
const SEND = (max = 10) => ({ max_transactions_per_request: max, features: ['solana:signAndSendTransaction'] })
const ONE = [['aapl', 100]]
const MIN = 60_000
const DAY = 86_400_000
const APPLE = { mint: MINT('aapl'), issuer: 'xStocks', name: 'Apple', symbol: 'AAPLx', decimals: 8, multiplier: 1, reference: 100 }
const SOLREF = (at = new Date(Date.now() - 60_000)) => ({ price: 200, source: 'coingecko', at: at.toISOString() })
const WITH_SOL = (at = new Date(Date.now() - 60_000), servedAt = Date.now()) => ({ ...APPLE, solReference: SOLREF(at), servedAt })

// The harness clock is virtual but AbortSignal.timeout is real: ten seconds after a kill it wakes the dead app, which then writes its old orders
// over the disk of a later test. No request here is slow, so the timer never fires.
AbortSignal.timeout = () => new AbortController().signal

const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const shelf = (ctx) => load(ctx, 'features/shelf/util/buy.ts')
const engine = (ctx) => load(ctx, 'features/basket/util/order.ts')
const leg = (id) => diskOrders().flatMap((o) => o.legs).find((l) => l.assetId === id)
const shelfLegs = () => JSON.parse(disk.get('shelf-buys:orders') ?? '[]').flatMap((o) => o.legs)
const landings = (ctx, id) => [...ctx.world.landed.values()].filter((l) => l.id === id && !l.err).length
const land = async (ctx, tx) => submit(ctx.world, kit.getBase64EncodedWireTransaction(await kit.signTransaction([ctx.wallet.signer.keyPair], tx)))
const reply = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })

// Changes the node's answer to one method. change edits the body, or returns a new one. setup() installs a clean network again.
function lie(method, change) {
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const req = init?.body ? JSON.parse(init.body) : {}
    const res = await real(url, init)
    if (req.method !== method) return res
    const body = await res.json()
    return reply(change(body, req.params) ?? body)
  }
}

// A wallet history the way a node keeps it: newest first, paged by before and limit, with slots, for one stock mint.
// row: { sig, slot, spent, gained, version, meta }
async function ledger(ctx, mint, rows) {
  const owner = ctx.wallet.account.address
  const ata = await ataOf(owner, TOKEN22, mint)
  lie('getSignaturesForAddress', (body, [address, { before, limit = 1000 } = {}]) => {
    if (address !== ata) return
    const all = [...rows.map((r) => ({ signature: r.sig, slot: r.slot, err: null, memo: null, blockTime: Math.floor(clock.now / 1000), confirmationStatus: 'finalized' })), ...(body.result ?? [])]
      .filter((r, i, a) => a.findIndex((x) => x.signature === r.signature) === i)
      .sort((a, b) => b.slot - a.slot)
    const from = before ? all.findIndex((r) => r.signature === before) + 1 : 0
    body.result = all.slice(from, from + limit)
  })
  const bal = (m, amount) => ({ accountIndex: 1, mint: m, owner, programId: m === USDC ? TOKEN : TOKEN22, uiTokenAmount: { amount: String(amount), decimals: 6, uiAmount: null, uiAmountString: '0' } })
  lie('getTransaction', (body, [sig, config]) => {
    const r = rows.find((x) => x.sig === sig)
    if (!r) return
    // A real node refuses a transaction newer than the version the caller says it can read.
    if ((r.version ?? 0) > (config.maxSupportedTransactionVersion ?? -1))
      return { jsonrpc: '2.0', id: body.id, error: { code: -32015, message: 'Transaction version (' + r.version + ') is not supported by the requesting client' } }
    const USD = 1_000_000_000n
    body.result = {
      slot: r.slot, blockTime: null, version: r.version ?? 0,
      transaction: { signatures: [sig], message: { accountKeys: [owner], header: {}, instructions: [], recentBlockhash: '' } },
      meta: {
        err: null, fee: 5000, innerInstructions: [], logMessages: [], rewards: [], preBalances: [5_000_000_000], postBalances: [5_000_000_000 - 5000],
        preTokenBalances: [bal(mint, 0), bal(USDC, USD)],
        postTokenBalances: [bal(mint, r.gained), bal(USDC, USD - BigInt(r.spent ?? 0))],
        ...r.meta,
      },
    }
  })
}

// A sign-and-send wallet is open when the app dies: the leg is saved with no signature. held is what the wallet still has.
async function unknownLeg() {
  let held
  const ctx = await setup({ habits: ONE, wallet: { caps: SEND(), behaviour: (txs) => ((held = txs[0]), 'hang') } })
  ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch(() => {})
  await until(() => held, 'wallet open')
  await restart(ctx)
  const { resolveUnknown } = await engine(ctx)
  const id = diskOrders()[0].id
  return { ctx, held, id, mint: ctx.world.mintOf('aapl'), resolve: (yes) => resolveUnknown(ctx.app.orders.orderStore, ctx.app.orders.chain, id, 'aapl', yes) }
}

// A sign-only basket of one company that was sent, never landed and is recorded expired.
async function expiredLeg() {
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => (w.cfg('aapl').fate = 'drop') })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  ctx.world.height += 400
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(leg('aapl').status, 'expired')
  ctx.world.cfg('aapl').fate = 'confirm'
  return { ctx, id: res.order.id, mint: ctx.world.mintOf('aapl') }
}

// The app dies while a sign-only wallet is open: every leg is on the order as "not sent".
async function placeholder(opts = {}) {
  const ctx = await setup({ habits: ONE, wallet: { behaviour: () => 'hang' }, ...opts })
  const q = await quote(ctx)
  await opts.afterQuote?.(ctx)
  ctx.app.buy.buyBasket(q, ctx.wallet).catch(() => {})
  await until(() => ctx.wallet.calls.sign.length === 1, 'wallet open')
  await restart(ctx)
  ctx.wallet.behaviour = () => 'sign'
  return { ctx, id: diskOrders()[0].id }
}

// ---------- 1. a decline drops the placeholder order ----------

test('decline: a sign-only wallet that declines leaves no order, sends nothing, and the same basket is then bought exactly once', async () => {
  const ctx = await setup({ wallet: { behaviour: () => 'decline' } })
  await assert.rejects(ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet), /Nothing was signed/)
  assert.deepEqual([diskOrders(), ctx.world.sent.length], [[], 0])
  ctx.wallet.behaviour = () => 'sign'
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  for (const id of ['nflx', 'aapl', 'tsla']) assert.equal(landings(ctx, id), 1)
})

test('decline: a signed leg is never dropped: the second approval is declined, or the disk fails twice right after it, and the first purchase stays on record', async () => {
  for (const mode of ['decline', 'disk']) {
    const ctx = await setup({ habits: [['nflx', 200], ['aapl', 150]], wallet: { caps: SIGN(1) } })
    let broken = 0
    disk.set = (k, v) => {
      if (k === 'basket:orders' && broken-- > 0) throw new Error('disk full')
      return Map.prototype.set.call(disk, k, v)
    }
    ctx.wallet.behaviour = (_t, { request }) => (request === 2 ? ((broken = mode === 'disk' ? 2 : 0), mode === 'decline' ? 'decline' : 'sign') : 'sign')
    try {
      await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch(() => {})
      const first = diskOrders()[0]?.legs.find((l) => l.signature)
      assert.ok(first && ctx.world.sent.some((s) => s.sig === first.signature), mode + ': the sent purchase is on disk')
      assert.equal(ctx.world.sent.length, 1, mode)
    } finally {
      delete disk.set
    }
    ctx.wallet.behaviour = () => 'sign'
    await restart(ctx)
    await ctx.app.orders.resumePending()
    await retry(ctx, diskOrders()[0].id, ctx.wallet)
    await ctx.app.orders.settleOrder(diskOrders()[0].id)
    assert.deepEqual([landings(ctx, 'nflx'), landings(ctx, 'aapl')], [1, 1], mode)
  }
})

// ---------- 2. one order per week and owner ----------

test('week lock: a second wallet on the same phone can buy the same company in the same week', async () => {
  const ctx = await setup({ habits: ONE })
  const a = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(a.order.id)
  const second = await makeWallet(ctx.world)
  const q = await ctx.app.buy.quoteBasket(planOf(ctx.app), second.account.address, second)
  const b = await ctx.app.buy.buyBasket(q, second)
  await ctx.app.orders.settleOrder(b.order.id)
  assert.equal(landings(ctx, 'aapl'), 2)
})

test("week lock: a purchase by a second wallet does not take away the first wallet's Retry", async () => {
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => (w.cfg('aapl').fate = 'fail') })
  const a = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(a.order.id)
  assert.equal(leg('aapl').status, 'failed')
  ctx.world.cfg('aapl').fate = 'confirm'
  clock.now += MIN
  const second = await makeWallet(ctx.world)
  const b = await ctx.app.buy.buyBasket(await ctx.app.buy.quoteBasket(planOf(ctx.app), second.account.address, second), second)
  await ctx.app.orders.settleOrder(b.order.id)
  ctx.world.owner = ctx.wallet.account.address
  await retry(ctx, a.order.id, ctx.wallet)
})

test('week lock: a sign-and-send wallet that plainly declines does not lock the week to that exact basket', async () => {
  const ctx = await setup({ habits: ONE, wallet: { caps: SEND(), behaviour: () => 'decline' } })
  await assert.rejects(ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet), /Nothing was signed/)
  ctx.app.spend.setBudget(10_000_000)
  assert.equal((await quote(ctx)).budgetMicros, 10_000_000)
})

test('week lock: the app closed with the wallet open and the stock then rose 6%: the basket can still be bought some way', async () => {
  const { ctx, id } = await placeholder()
  ctx.world.cfg('aapl').rate = 0.94
  ctx.world.shelf.aapl.reference = 106
  const why = []
  const got = (await retry(ctx, id, ctx.wallet).catch((e) => void why.push('retry: ' + e.message))) ?? (await quote(ctx).catch((e) => void why.push('new quote: ' + e.message)))
  assert.ok(got, why.join(' | '))
})

// ---------- 3. Retry while an approval is open ----------

test('open approval: Retry is refused while the first approval is still open, and nothing is bought twice when it is answered', async () => {
  let answer
  const wait = new Promise((r) => (answer = r))
  const ctx = await setup({ habits: ONE, wallet: { behaviour: () => ({ wait }) } })
  const buy = ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await until(() => ctx.wallet.calls.sign.length === 1, 'wallet open')
  assert.equal(leg('aapl').status, 'failed', 'the receipt offers Retry at this moment')
  await assert.rejects(retry(ctx, diskOrders()[0].id, ctx.wallet), /already running/)
  answer()
  await ctx.app.orders.settleOrder((await buy).order.id)
  assert.deepEqual([landings(ctx, 'aapl'), ctx.wallet.calls.sign.length], [1, 1])
})

test('open approval: a sign-only wallet that never answers does not block buying after the approval time is over', async () => {
  const ctx = await setup({ habits: ONE, wallet: { behaviour: () => 'hang' } })
  ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch(() => {})
  await until(() => ctx.wallet.calls.sign.length === 1, 'wallet open')
  clock.now += DAY
  ctx.world.height += 200_000
  ctx.wallet.behaviour = () => 'sign'
  await tick(20)
  await retry(ctx, diskOrders()[0].id, ctx.wallet)
})

// ---------- 4. a kill at every write and at every network call ----------

const TWO = [['nflx', 200], ['aapl', 150]]
async function finish(ctx) {
  await restart(ctx)
  await ctx.app.orders.resumePending()
  const { resolveUnknown, isIntent } = await engine(ctx)
  clock.now += 11 * MIN
  for (const o of diskOrders()) for (const l of o.legs.filter(isIntent)) await resolveUnknown(ctx.app.orders.orderStore, ctx.app.orders.chain, o.id, l.assetId, true)
  const order = diskOrders()[0]
  const bought = order
    ? await retry(ctx, order.id, ctx.wallet).catch((e) => { if (!/Nothing to retry/.test(e.message)) throw e })
    : await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  if (bought) await ctx.app.orders.settleOrder(bought.order.id)
}
for (const [mode, caps] of [['sign-only', SIGN(1)], ['sign-and-send', SEND(1)]]) {
  for (const where of ['write', 'before a call', 'after a call'])
    test(
      'kill sweep, ' + mode + ', at every ' + where + ': each company is bought exactly once in the end',
      async () => {
        let n = 1
        for (; n < 400; n++) {
          const ctx = await setup({ habits: TWO, wallet: { caps } })
          const q = await quote(ctx)
          let seen = 0
          disk.set = (k, v) => {
            if (proc.dead) return disk
            Map.prototype.set.call(disk, k, v)
            if (where === 'write' && k === 'basket:orders' && ++seen === n) kill()
            return disk
          }
          if (where !== 'write') ctx.world.killOn(() => ++seen === n, where.split(' ')[0])
          let done = false
          ctx.app.buy
            .buyBasket(q, ctx.wallet)
            .then((r) => ctx.app.orders.settleOrder(r.order.id))
            .then(
              () => (done = true),
              () => (done = true),
            )
          await until(() => proc.dead || done, 'killed or finished')
          const dead = proc.dead
          delete disk.set
          ctx.world.traps.length = 0
          if (!dead) break
          await finish(ctx)
          assert.deepEqual([landings(ctx, 'nflx'), landings(ctx, 'aapl')], [1, 1], 'killed at ' + where + ' ' + n)
          assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed' }, 'killed at ' + where + ' ' + n)
        }
        assert.ok(n > 4 && n < 400, 'kill points tried: ' + (n - 1))
        console.log('kill points, ' + mode + ', ' + where + ': ' + (n - 1))
      },
    )
}

// The same sweep for Retry, single buys and sales: killed at every disk write and just before and after every network call, then opened again.
// make() gives a fresh app with the work ready, start(ctx) does it, recover(ctx) is what the person and the app do after the restart, end(ctx) checks the result.
function killSweep(name, key, { make, start, recover, end, walletKill }) {
  for (const where of ['write', 'before a call', 'after a call', ...(walletKill ? ['the wallet has sent'] : [])])
    test(
      'kill sweep, ' +
        name +
        ', ' +
        (where === 'the wallet has sent' ? 'killed after ' : 'at every ') +
        where +
        ': bought or sold exactly once in the end, nothing landed is lost',
      async () => {
        let n = 1
        for (; n < 400; n++) {
          const ctx = await make()
          let seen = 0
          disk.set = (k, v) => {
            if (proc.dead) return disk
            Map.prototype.set.call(disk, k, v)
            if (where === 'write' && k === key && ++seen === n) kill()
            return disk
          }
          if (where === 'the wallet has sent') {
            if (n === 1) walletKill(ctx)
          } else if (where !== 'write') ctx.world.killOn(() => ++seen === n, where.split(' ')[0])
          let done = false
          start(ctx).then(
            () => (done = true),
            () => (done = true),
          )
          await until(() => proc.dead || done, 'killed or finished')
          const dead = proc.dead
          delete disk.set
          ctx.world.traps.length = 0
          if (!dead) break
          await recover(ctx)
          end(ctx, 'killed at ' + where + ' ' + n)
        }
        assert.ok(n > (where === 'the wallet has sent' ? 1 : 2) && n < 400, 'kill points tried: ' + (n - 1))
        console.log('kill points, ' + name + ', ' + where + ': ' + (n - 1))
      },
    )
}
const releaseIntents = async (ctx, store, orders) => {
  clock.now += 11 * MIN
  const { resolveUnknown, isIntent } = await engine(ctx)
  for (const o of orders) for (const l of o.legs.filter(isIntent)) await resolveUnknown(store, ctx.app.orders.chain, o.id, l.assetId, true)
}

for (const [mode, caps] of [['sign-only', SIGN(1)], ['sign-and-send', SEND(1)]])
  killSweep('Retry of a failed leg, ' + mode, 'basket:orders', {
    make: async () => {
      const ctx = await setup({ habits: TWO, wallet: { caps }, worldTweaks: (w) => (w.cfg('aapl').fate = 'fail') })
      const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
      await ctx.app.orders.settleOrder(res.order.id)
      assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'failed' })
      ctx.world.cfg('aapl').fate = 'confirm'
      return ctx
    },
    start: (ctx) => retry(ctx, diskOrders()[0].id, ctx.wallet).then((r) => ctx.app.orders.settleOrder(r.order.id)),
    walletKill: mode === 'sign-and-send' ? (ctx) => (ctx.wallet.behaviour = () => ({ killAfterSend: true })) : undefined,
    recover: finish,
    end: (ctx, at) => {
      assert.deepEqual([landings(ctx, 'nflx'), landings(ctx, 'aapl')], [1, 1], at)
      assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed' }, at)
    },
  })

// A wallet that signs and sends in its own process. An app that is already dead never opens it: the harness wallet makes the same refusal.
const sendBuyer = (ctx) => ({
  chain: 'solana:mainnet',
  account: ctx.wallet.account,
  signAndSendTransaction: async ([tx]) => {
    if (proc.dead) return new Promise(() => {})
    const signed = await kit.signTransaction([ctx.wallet.signer.keyPair], tx)
    await submit(ctx.world, kit.getBase64EncodedWireTransaction(signed))
    if (ctx.killWalletSend) {
      kill()
      return new Promise(() => {})
    }
    return [Uint8Array.from(kit.getBase58Encoder().encode(kit.getSignatureFromTransaction(signed)))]
  },
})

// Killed at the first write of the buy, the app is gone before it opens the wallet. A dead app that still reached the wallet landed the purchase
// at a random moment of the recovery, so the sweep below sometimes read "sent" and sometimes "confirmed" for the same kill point.
test('kill sweep: an app killed at the write that records the buy never opens the sign-and-send wallet, so nothing lands', async () => {
  const ctx = await setup()
  const owner = ctx.wallet.account.address
  const mint = ctx.world.mintOf('aapl')
  const s = await shelf(ctx)
  const q = await s.quoteBuy(2, 'USDC', mint, owner, APPLE)
  disk.set = (k, v) => {
    Map.prototype.set.call(disk, k, v)
    if (k === 'shelf-buys:orders') kill()
    return disk
  }
  try {
    s.executeBuy(sendBuyer(ctx), owner, q, APPLE).catch(() => {})
    await until(() => proc.dead, 'killed')
  } finally {
    delete disk.set
  }
  await assert.rejects(until(() => landings(ctx, 'aapl') > 0, 'a landing'), /never reached/)
})

for (const pay of ['USDC', 'SOL'])
  for (const mode of ['sign-only', 'sign-and-send']) {
    const asset = () => (pay === 'SOL' ? WITH_SOL() : APPLE)
    killSweep('single buy paid in ' + pay + ', ' + mode, 'shelf-buys:orders', {
      make: async () => {
        const ctx = await setup()
        const owner = ctx.wallet.account.address
        const mint = pay === 'SOL' ? (await solMarket(ctx)).mint : ctx.world.mintOf('aapl')
        ctx.single = { owner, mint }
        ctx.buyer =
          mode === 'sign-only'
            ? ctx.wallet
            : sendBuyer(ctx)
        ctx.q = await (await shelf(ctx)).quoteBuy(2, pay, mint, owner, asset())
        return ctx
      },
      walletKill: mode === 'sign-and-send' ? (ctx) => (ctx.killWalletSend = true) : undefined,
      start: async (ctx) => {
        const s = await shelf(ctx)
        await s.confirmSignature(await s.executeBuy(ctx.buyer, ctx.single.owner, ctx.q, asset()))
      },
      recover: async (ctx) => {
        ctx.killWalletSend = false
        await restart(ctx)
        const s = await shelf(ctx)
        await s.resumeShelfBuys()
        await releaseIntents(ctx, s.shelfStore, s.shelfStore.all())
        // Nothing landed and nothing is open: the person buys again. A signed purchase was already sent by the resume above.
        if (landings(ctx, 'aapl') === 0) await s.confirmSignature(await s.executeBuy(ctx.buyer, ctx.single.owner, await s.quoteBuy(2, pay, ctx.single.mint, ctx.single.owner, asset()), asset()))
      },
      end: (ctx, at) => {
        assert.equal(landings(ctx, 'aapl'), 1, at)
        assert.deepEqual(shelfLegs().map((l) => l.status).filter((x) => x === 'confirmed'), ['confirmed'], at + ': ' + JSON.stringify(shelfLegs().map((l) => l.status)))
        assert.ok(shelfLegs().every((l) => l.status === 'confirmed' || l.status === 'failed'), at + ': a leg is still open')
      },
    })
  }

const STOCK_RAW = 200_000_000n
const sellMods = (ctx) => Promise.all([load(ctx, 'features/sell/util/sell.ts'), load(ctx, 'features/sell/data-access/sell-orders.ts')]).then(([sell, store]) => ({ sell, store }))
const sellRecords = () => JSON.parse(disk.get('sells:orders') ?? '[]')
const HALF = (ctx, sell) => sell.quoteSale(ctx.wallet.account.address, ctx.world.mintOf('aapl'), { assetId: null, name: 'Apple', symbol: 'AAPLx', price: null }, { kind: 'percent', percent: 50 }, ctx.wallet)
killSweep('sale', 'sells:orders', {
  make: async () => {
    const ctx = await setup({ worldTweaks: (w) => (w.hold[w.mintOf('aapl')] = STOCK_RAW) })
    const { sell } = await sellMods(ctx)
    ctx.q = await HALF(ctx, sell)
    return ctx
  },
  start: async (ctx) => {
    const { sell, store } = await sellMods(ctx)
    await store.settleSell((await sell.sellToken(ctx.q, ctx.wallet)).id)
  },
  recover: async (ctx) => {
    await restart(ctx)
    const { sell, store } = await sellMods(ctx)
    await store.resumeSells()
    await releaseIntents(ctx, store.sellStore, store.getSells())
    // Nothing left the wallet: the person sells again. A sale that landed is never offered a second time by the record.
    if (ctx.world.hold[ctx.world.mintOf('aapl')] === STOCK_RAW) await store.settleSell((await sell.sellToken(await HALF(ctx, sell), ctx.wallet)).id)
  },
  end: (ctx, at) => {
    assert.equal(ctx.world.hold[ctx.world.mintOf('aapl')], STOCK_RAW / 2n, at)
    assert.equal(landings(ctx, 'aapl'), 1, at)
    assert.deepEqual(sellRecords().flatMap((o) => o.legs.map((l) => l.status)).filter((x) => x === 'confirmed'), ['confirmed'], at)
  },
})

// ---------- 5. recover() and the history match ----------

test('recover: a sign-only leg knows its signature, so another purchase of the same stock at 96% of the size is not taken as this one', async () => {
  const { ctx, id, mint } = await expiredLeg()
  await ledger(ctx, mint, [{ sig: 'boughtInAnotherApp', slot: ctx.world.height, spent: 4_800_000, gained: 4_800_000 }])
  const again = await retry(ctx, id, ctx.wallet).catch(() => null)
  if (again) await ctx.app.orders.settleOrder(id)
  assert.notEqual(leg('aapl').signature, 'boughtInAnotherApp')
  assert.equal(landings(ctx, 'aapl'), 1)
})

test('recover: one leg with two possible matches does not stop the Retry of the other legs', async () => {
  const ctx = await setup({ habits: TWO, worldTweaks: (w) => (w.cfg('aapl').fate = w.cfg('nflx').fate = 'fail') })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  ctx.world.cfg('aapl').fate = ctx.world.cfg('nflx').fate = 'confirm'
  const { micros } = leg('aapl')
  await ledger(ctx, ctx.world.mintOf('aapl'), ['one', 'two'].map((sig) => ({ sig, slot: ctx.world.height, spent: micros, gained: micros })))
  await retry(ctx, res.order.id, ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(landings(ctx, 'nflx'), 1)
})

test("unknown leg: two possible matches still have a way out after a day and the person's own answer", async () => {
  const { ctx, mint, resolve } = await unknownLeg()
  await ledger(ctx, mint, ['one', 'two'].map((sig) => ({ sig, slot: ctx.world.height, spent: 5_000_000, gained: 5_000_000 })))
  clock.now += DAY
  assert.notEqual(await resolve(true), 'ambiguous')
})

test('recover: two released legs of two weeks never both take the same purchase', async () => {
  const ctx = await setup({ habits: ONE })
  const mint = ctx.world.mintOf('aapl')
  const order = (id, week, age) => ({
    id, week, owner: ctx.wallet.account.address, createdAt: clock.now - age,
    legs: [{ assetId: 'aapl', name: 'Apple', symbol: 'AAPLx', mint, decimals: 8, multiplier: 1, micros: 5_000_000, outAmount: '5000000', signature: '', lastValidBlockHeight: 950, tx: 'x', inMint: USDC, inAmount: '5000000', startSlot: 900, status: 'failed', walletSent: true, misses: 0, attempt: 0, prevSignatures: [], error: 'Released', startedAt: clock.now - age, updatedAt: clock.now - age }],
  })
  disk.set('basket:orders', JSON.stringify([order('new', '2026-12-25', DAY), order('old', '2026-12-18', 5 * DAY)]))
  await restart(ctx)
  await ledger(ctx, mint, [{ sig: 'onePurchase', slot: 960, spent: 5_000_000, gained: 5_000_000 }])
  await ctx.app.orders.resumePending()
  assert.equal(diskOrders().filter((o) => o.legs[0].signature === 'onePurchase').length, 1)
})

test('recover: a sale the app closed on is not recorded as sold because the same stock was bought elsewhere', async () => {
  const ctx = await setup({ wallet: { behaviour: () => 'hang' }, worldTweaks: (w) => (w.hold[w.mintOf('aapl')] = 200_000_000n) })
  const mint = ctx.world.mintOf('aapl')
  const owner = ctx.wallet.account.address
  const sell = await load(ctx, 'features/sell/util/sell.ts')
  const q = await sell.quoteSale(owner, mint, { assetId: null, name: 'Apple', symbol: 'AAPLx', price: null }, { kind: 'percent', percent: 50 }, ctx.wallet)
  sell.sellToken(q, ctx.wallet).catch(() => {})
  await until(() => ctx.wallet.calls.sign.length === 1, 'wallet open')
  await restart(ctx)
  await ledger(ctx, mint, [{ sig: 'aPurchase', slot: ctx.world.height, spent: q.outAmount, gained: q.rawIn }])
  await (await load(ctx, 'features/sell/data-access/sell-orders.ts')).resumeSells()
  const l = JSON.parse(disk.get('sells:orders'))[0].legs[0]
  assert.deepEqual([l.status, l.signature], ['failed', ''])
})

// ---------- 6. history when the node pages, prunes, lags or meets a new transaction version ----------

test('history: a purchase behind 250 newer transfers of the same stock is found on a later page', async () => {
  const { ctx, held, mint, resolve } = await unknownLeg()
  const sig = await land(ctx, held)
  await ledger(ctx, mint, Array.from({ length: 250 }, (_, i) => ({ sig: 'dust' + i, slot: ctx.world.height + 1 + i, spent: 0, gained: 1 })))
  assert.equal(await resolve(false), 'adopted')
  assert.equal(leg('aapl').signature, sig)
})

test('history: a stranger who sends one unit of the stock in a version 1 transaction cannot lock the leg for good', async () => {
  const { ctx, mint, resolve } = await unknownLeg()
  await ledger(ctx, mint, [{ sig: 'dustV1', slot: ctx.world.height, spent: 0, gained: 1, version: 1 }])
  clock.now += 11 * MIN
  assert.equal(await resolve(true), 'released')
})

test('history: a node that has pruned the slots of the attempt is not read as "nothing found"', async () => {
  const ctx = await setup({ habits: ONE })
  ctx.world.killOn((c) => c.name === 'sendTransaction', 'after')
  ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch(() => {})
  await until(() => proc.dead, 'killed after the send')
  assert.equal(landings(ctx, 'aapl'), 1)
  ctx.world.height += 900_000
  clock.now += 3 * DAY
  await restart(ctx)
  const oldest = ctx.world.height - 400_000
  lie('getSignatureStatuses', ({ result }) => void (result.value = result.value.map((v) => (v && v.slot < oldest ? null : v))))
  lie('getSignaturesForAddress', (body) => void (body.result = body.result.filter((r) => r.slot >= oldest)))
  ctx.world.firstBlock = oldest
  await ctx.app.orders.resumePending()
  const again = await retry(ctx, diskOrders()[0].id, ctx.wallet).catch(() => null)
  if (again) await ctx.app.orders.settleOrder(again.order.id)
  assert.equal(landings(ctx, 'aapl'), 1, 'bought ' + landings(ctx, 'aapl') + ' times')
})

test('lag: behind a load balancer the height comes from a current node and the slot, status and history from one that is behind: a landed purchase is not bought again', async () => {
  const ctx = await setup({ habits: ONE })
  lie('getSlot', (body) => void (body.result = 1))
  lie('getSignatureStatuses', ({ result }) => {
    result.context.slot = 1
    result.value = [null]
  })
  lie('getSignaturesForAddress', (body) => void (body.result = []))
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  ctx.world.height += 400
  await ctx.app.orders.settleOrder(res.order.id)
  const after = leg('aapl').status
  const again = await retry(ctx, res.order.id, ctx.wallet).catch(() => null)
  if (again) await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(landings(ctx, 'aapl'), 1, 'recorded ' + after + ', bought ' + landings(ctx, 'aapl') + ' times')
})

test('lag: Retry of a released leg refuses when the status answer comes from a node that is behind', async () => {
  const ctx = await setup({ habits: ONE, wallet: { caps: SEND() }, worldTweaks: (w) => (w.cfg('aapl').fate = 'drop') })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  const sig = leg('aapl').signature
  clock.now += 11 * MIN
  ctx.world.height += 3000
  const { resolveUnknown } = await engine(ctx)
  assert.equal(await resolveUnknown(ctx.app.orders.orderStore, ctx.app.orders.chain, res.order.id, 'aapl', true), 'released')
  ctx.world.landed.set(sig, { id: 'aapl', err: null, status: 'confirmed', slot: ctx.world.height })
  ctx.world.cfg('aapl').fate = 'confirm'
  lie('getSignatureStatuses', ({ result }) => {
    result.context.slot = 1
    result.value = [null]
  })
  lie('getSignaturesForAddress', (body) => void (body.result = []))
  await retry(ctx, res.order.id, ctx.wallet).catch(() => {})
  assert.equal(landings(ctx, 'aapl'), 1, 'bought ' + landings(ctx, 'aapl') + ' times')
})

test('polling: an outage longer than the 90 seconds leaves the leg pending, never failed or expired, and the next look finishes it', async () => {
  const ctx = await setup({ habits: ONE })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  ctx.world.rpcDown = new Set(['getSignatureStatuses'])
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(leg('aapl').status, 'sent')
  ctx.world.rpcDown = undefined
  await ctx.app.orders.resumePending()
  assert.deepEqual([leg('aapl').status, landings(ctx, 'aapl')], ['confirmed', 1])
})

// ---------- 7. single-stock buys paid in SOL: the harness never builds one, so this section does ----------

const le = (n, len) => Uint8Array.from({ length: len }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 255n))
const cat = (...p) => Uint8Array.from(p.flatMap((x) => [...x]))
const key = (a) => kit.getAddressEncoder().encode(kit.address(a))
const acct = (lamports, owner, data = new Uint8Array()) => ({ data: [Buffer.from(data).toString('base64'), 'base64'], executable: false, lamports: Number(lamports), owner, rentEpoch: 0, space: data.length })
const tokenAcct = (mint, owner, amount, program, lamports = RENT) => {
  const d = new Uint8Array(165)
  d.set(key(mint), 0)
  d.set(key(owner), 32)
  d.set(le(amount, 8), 64)
  d[108] = 1
  return acct(lamports, program, d)
}
const { WRITABLE: W, WRITABLE_SIGNER: WS, READONLY: RO } = kit.AccountRole
const LAMPORTS_PER_MICRO = 5 // SOL at 200 dollars, a share at 100 dollars

// Jupiter for SOL buys: wrap, swap, close, as it builds them. opts: solTimes (the USDC to SOL quote is this many times too high), payTimes (the stock
// quote then pays out this many times too little), wrapped (wrapped SOL the wallet already holds; Jupiter closes that account at the end), drain, spent.
async function solMarket(ctx, opts = {}) {
  const { world } = ctx
  const owner = ctx.wallet.account.address
  const mint = world.mintOf('aapl')
  const wsolAta = await ataOf(owner, TOKEN, WSOL)
  const outAta = await ataOf(owner, TOKEN22, mint)
  const wrapped = opts.wrapped ?? null
  const state = { lamIn: 0n, out: 0n }
  world.accts.set(outAta, { kind: 'out', mint })
  const JUP = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'
  const build = (q) => {
    const ata = (at, m, program) => ({ programAddress: 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL', data: Uint8Array.from([1]), accounts: [[owner, WS], [at, W], [owner, WS], [m, RO], [SYSTEM, RO], [program, RO]] })
    const ixs = [
      { programAddress: 'ComputeBudget111111111111111111111111111111', data: cat([2], le(90_000, 4)) },
      { programAddress: 'ComputeBudget111111111111111111111111111111', data: cat([3], le(1000, 8)) },
      ...(wrapped === null ? [ata(wsolAta, WSOL, TOKEN)] : []),
      { programAddress: SYSTEM, data: cat(le(2, 4), le(q.inAmount, 8)), accounts: [[owner, WS], [wsolAta, W]] },
      { programAddress: TOKEN, data: Uint8Array.from([17]), accounts: [[wsolAta, W]] },
      ata(outAta, mint, TOKEN22),
      {
        programAddress: JUP,
        data: cat(
          [0xe5, 0x17, 0xcb, 0x97, 0x7a, 0xe3, 0xad, 0x2a],
          le(1, 4),
          [0, 100, 0, 1],
          le(q.inAmount, 8),
          le(q.outAmount, 8),
          le(100, 2),
          [0],
        ),
        accounts: [
          [TOKEN, RO],
          [owner, WS],
          [wsolAta, W],
          [outAta, W],
          [JUP, RO],
          [mint, RO],
          [JUP, RO],
          [world.mintOf('msft'), RO],
          [JUP, RO],
        ],
      },
      {
        programAddress: TOKEN,
        data: Uint8Array.from([9]),
        accounts: [
          [wsolAta, W],
          [owner, W],
          [owner, WS],
        ],
      },
    ].map((ix) => ({ ...ix, accounts: (ix.accounts ?? []).map(([address, role]) => ({ address, role })) }))
    const blockhash = kit.getBase58Decoder().decode(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? ++world.swapCount : i * 3 + 1)))
    const lastValidBlockHeight = world.height + 150
    const m = kit.pipe(
      kit.createTransactionMessage({ version: 0 }),
      (x) => kit.setTransactionMessageFeePayer(owner, x),
      (x) => kit.setTransactionMessageLifetimeUsingBlockhash({ blockhash, lastValidBlockHeight: BigInt(lastValidBlockHeight) }, x),
      (x) => kit.appendTransactionMessageInstructions(ixs, x),
    )
    const built = { id: 'aapl', mint, lastValidBlockHeight, creates: [outAta], inAmount: BigInt(q.inAmount), inMint: WSOL, outAmount: BigInt(q.outAmount) }
    world.swaps.set(blockhash, built)
    world.swapByMint.set(mint, built)
    Object.assign(state, { lamIn: built.inAmount, out: built.outAmount })
    return { swapTransaction: kit.getBase64EncodedWireTransaction(kit.compileTransaction(m)), lastValidBlockHeight }
  }
  const ownerAfter = () => BigInt(world.lamports) - 5090n - BigInt(RENT) - state.lamIn - BigInt(opts.drain ?? 0) + (wrapped === null ? 0n : wrapped + BigInt(RENT))
  const view = (after) => (a) => {
    if (a === owner) return acct(after ? ownerAfter() : world.lamports, SYSTEM)
    if (a === wsolAta) return after || wrapped === null ? null : tokenAcct(WSOL, owner, wrapped, TOKEN, wrapped + BigInt(RENT))
    if (a === outAta) return after ? tokenAcct(mint, owner, state.out, TOKEN22) : null
    return null
  }
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const u = new URL(String(url))
    if (u.pathname.endsWith('/quote')) {
      const { inputMint, outputMint, amount } = Object.fromEntries(u.searchParams)
      const answer = (out) =>
        reply({
          inputMint,
          outputMint,
          inAmount: amount,
          outAmount: String(Math.floor(out)),
          priceImpactPct: '0.001',
          routePlan: [{ swapInfo: { label: 'Pool', inputMint, outputMint } }],
        })
      if (outputMint === WSOL)
        return answer(Number(amount) * (opts.lamportsPerMicro ?? LAMPORTS_PER_MICRO) * (opts.solTimes ?? 1))
      if (inputMint === WSOL && outputMint === mint)
        return answer((Number(amount) * (opts.rawPerLamport ?? 1 / LAMPORTS_PER_MICRO)) / (opts.payTimes ?? 1))
      // The way back: the same pool, the other way round.
      if (inputMint === mint && outputMint === 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v')
        return answer((Number(amount) * (opts.payTimes ?? 1)) / (opts.rawPerLamport ?? 1 / LAMPORTS_PER_MICRO) / (opts.lamportsPerMicro ?? LAMPORTS_PER_MICRO))
    }
    if (u.pathname.endsWith('/swap')) {
      const { quoteResponse } = JSON.parse(init.body)
      if (quoteResponse.inputMint === WSOL) return reply(build(quoteResponse))
    }
    return real(url, init)
  }
  lie('getMultipleAccounts', (body, [addresses]) => void (body.result.value = addresses.map(view(false))))
  lie('simulateTransaction', (body, [, config]) => void (body.result.value = { ...body.result.value, err: null, accounts: config.accounts.addresses.map(view(true)) }))
  // The landed swap as a node reports it: lamports on the owner, and a wrapped SOL row only for an account that existed before and was closed.
  lie('getTransaction', (body) => {
    if (!body.result) return
    const row = (m, amount) => ({ accountIndex: 1, mint: m, owner, programId: TOKEN, uiTokenAmount: { amount: String(amount), decimals: 9, uiAmount: null, uiAmountString: '0' } })
    body.result.transaction.message.accountKeys = [owner]
    Object.assign(body.result.meta, {
      preBalances: [world.lamports], postBalances: [Number(ownerAfter())],
      preTokenBalances: wrapped === null ? [] : [row(WSOL, wrapped)],
      postTokenBalances: [row(mint, state.out)],
    })
  })
  return { owner, mint, outAta, wsolAta }
}

test('SOL buy: an honest one is quoted with its cost, signed once, sent once and confirmed', async () => {
  const ctx = await setup()
  const { owner, mint } = await solMarket(ctx)
  const { quoteBuy, executeBuy, confirmSignature } = await shelf(ctx)
  const q = await quoteBuy(2, 'SOL', mint, owner)
  assert.deepEqual([q.inAmount, q.cost.rentLamports, q.cost.feeLamports], ['10000000', RENT, 5090])
  assert.equal(await confirmSignature(await executeBuy(ctx.wallet, owner, q, WITH_SOL())), 'confirmed')
  assert.deepEqual([landings(ctx, 'aapl'), ctx.wallet.calls.sign.length], [1, 1])
})

for (const [what, asset, said] of [
  ['has no independent SOL price', () => ({ ...APPLE, servedAt: Date.now() }), /no independent SOL price/],
  ['has an independent SOL price from 2 hours ago', () => WITH_SOL(new Date(Date.now() - 7_200_000)), /more than an hour old/],
  ['has an independent SOL price dated 10 minutes ahead of the service clock', () => WITH_SOL(new Date(Date.now() + 600_000)), /in the future/],
  ['has an independent SOL price with no date', () => ({ ...WITH_SOL(), solReference: { price: 200, source: 'coingecko', at: '' } }), /no date/],
  ['has an independent SOL price 8% under what Jupiter used', () => ({ ...WITH_SOL(), solReference: { ...SOLREF(), price: 216 } }), /more than 5% apart/],
])
  test('SOL buy: an asset that ' + what + ' is refused for SOL and the wallet is not asked', async () => {
    const ctx = await setup()
    const { owner, mint } = await solMarket(ctx)
    const { quoteBuy, executeBuy } = await shelf(ctx)
    await assert.rejects(quoteBuy(2, 'SOL', mint, owner, asset()).then((q) => executeBuy(ctx.wallet, owner, q, asset())), said)
    assert.equal(ctx.wallet.calls.sign.length, 0)
  })

test('basket price: a stock price dated 10 minutes ahead of the service clock is dropped, 4 minutes ahead is bought', async () => {
  const ahead = await setup()
  ahead.world.shelf.aapl.referenceAt = new Date(clock.now + 10 * MIN).toISOString()
  const q = await quote(ahead)
  assert.ok(!q.legs.some((l) => l.assetId === 'aapl'))
  assert.match(q.dropped.find((d) => d.assetId === 'aapl')?.reason, /in the future/)
  const near = await setup()
  near.world.shelf.aapl.referenceAt = new Date(clock.now + 4 * MIN).toISOString()
  assert.ok((await quote(near)).legs.some((l) => l.assetId === 'aapl'))
})

// SOL 60.5 dollars, a share 140 dollars, multiplier 1.0028, 8 decimals: one dollar is 16528925 lamports and 712,000 raw units.
test('SOL buy: a real-sized buy of a 140 dollar stock with a multiplier is bought, and the same buy at a 100 times worse stock quote is refused when it is quoted, with both prices in the refusal', async () => {
  for (const multiplier of [1.0028, 10]) {
    const NVDA = {
      mint: MINT('aapl'),
      issuer: 'xStocks',
      name: 'Nvidia',
      symbol: 'NVDAx',
      decimals: 8,
      multiplier,
      reference: 140.83,
      servedAt: Date.now(),
      solReference: { price: 60.5, source: 'coingecko', at: new Date(Date.now() - 60_000).toISOString() },
    }
    const rawPerLamport = 60.5 / 140.83 / 10 / multiplier
    const lamportsPerMicro = 1000 / 60.5
    for (const [times, outcome] of [
      [1, 'bought'],
      [100, /9\d\d\d\.\d% above the reference price \(\$1\d\d\d\d\.\d\d a share against \$140\.83\)/],
    ]) {
      const ctx = await setup()
      const { owner, mint } = await solMarket(ctx, { lamportsPerMicro, rawPerLamport, payTimes: times })
      const { quoteBuy, executeBuy } = await shelf(ctx)
      if (outcome === 'bought')
        assert.ok(await executeBuy(ctx.wallet, owner, await quoteBuy(1, 'SOL', mint, owner, NVDA), NVDA))
      else await assert.rejects(quoteBuy(1, 'SOL', mint, owner, NVDA), outcome)
      assert.equal(ctx.wallet.calls.sign.length, outcome === 'bought' ? 1 : 0)
    }
  }
})

test('SOL buy: USDC does not need an independent SOL price', async () => {
  const ctx = await setup()
  const owner = ctx.wallet.account.address
  const { quoteBuy, executeBuy } = await shelf(ctx)
  assert.ok(await executeBuy(ctx.wallet, owner, await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), owner, APPLE), APPLE))
  assert.equal(ctx.wallet.calls.sign.length, 1)
})

test('SOL buy: 4 percent from the independent SOL price is allowed and 5 minutes ahead of the service clock is allowed', async () => {
  const ctx = await setup()
  const { owner, mint } = await solMarket(ctx)
  const { quoteBuy, executeBuy } = await shelf(ctx)
  const asset = { ...WITH_SOL(new Date(Date.now() + 240_000)), solReference: { ...SOLREF(new Date(Date.now() + 240_000)), price: 192.5 } }
  assert.ok(await executeBuy(ctx.wallet, owner, await quoteBuy(2, 'SOL', mint, owner, asset), asset))
})

test('SOL buy: a wallet one lamport short of the amount, the network fee and the rent of the two accounts it opens is refused with the exact sums before any simulation, and the exact sum is allowed', async () => {
  const ctx = await setup()
  const { owner, mint } = await solMarket(ctx)
  const { quoteBuy } = await shelf(ctx)
  ctx.world.lamports = 14_083_649
  await assert.rejects(
    quoteBuy(2, 'SOL', mint, owner),
    /Not enough SOL: this needs 0\.01408365 SOL and your wallet holds 0\.014083649 SOL\.$/,
  )
  assert.equal(ctx.world.calls.filter((c) => c.name === 'simulateTransaction').length, 0)
  ctx.world.lamports = 14_083_650
  assert.ok(await quoteBuy(2, 'SOL', mint, owner))
})

test('SOL buy: one lamport more than the amount, the fee and the rent is refused', async () => {
  const ctx = await setup()
  const { owner, mint } = await solMarket(ctx, { drain: 1 })
  const { quoteBuy } = await shelf(ctx)
  await assert.rejects(quoteBuy(2, 'SOL', mint, owner), /more SOL than the fees and account rent/)
})

for (const [what, opts] of [
  ['and pays out 2 dollars of stock for 100 dollars of SOL', { solTimes: 50, payTimes: 50 }],
  ['and buys 100 dollars of stock instead of 2', { solTimes: 50 }],
])
  test('SOL buy: a Jupiter that says 2 dollars is 0.5 SOL ' + what + ' is stopped before the wallet opens', async () => {
    const ctx = await setup()
    const { owner, mint } = await solMarket(ctx, opts)
    const { quoteBuy, executeBuy } = await shelf(ctx)
    const got = await quoteBuy(2, 'SOL', mint, owner).then((q) => executeBuy(ctx.wallet, owner, q, WITH_SOL())).catch(() => null)
    assert.equal(ctx.wallet.calls.sign.length, 0, 'the wallet was asked for 0.5 SOL for a 2 dollar purchase' + (got ? ' and it was sent' : ''))
  })

test('SOL buy: 1 wrapped SOL the wallet already held is not unwrapped without a word', async () => {
  const ctx = await setup()
  const { owner, mint } = await solMarket(ctx, { wrapped: 1_000_000_000n })
  const { quoteBuy, executeBuy } = await shelf(ctx)
  await assert.rejects(quoteBuy(2, 'SOL', mint, owner).then((q) => executeBuy(ctx.wallet, owner, q, WITH_SOL())), /wrapped SOL/)
})

for (const [what, wrapped] of [['no wrapped SOL', undefined], ['1 wrapped SOL that the swap closed', 1_000_000_000n]])
  test('SOL buy: sent by the wallet, app killed, wallet with ' + what + ': the purchase is found in the history', async () => {
    const ctx = await setup()
    const { owner, mint } = await solMarket(ctx, { wrapped })
    const { quoteBuy, executeBuy } = await shelf(ctx)
    const wallet = { chain: 'solana:mainnet', account: ctx.wallet.account, signAndSendTransaction: async ([tx]) => (await land(ctx, tx), kill(), new Promise(() => {})) }
    const q = await quoteBuy(2, 'SOL', mint, owner)
    assert.equal(q.cost.unwrapsLamports, wrapped === undefined ? 0 : Number(wrapped), 'the quote says how much wrapped SOL it would unwrap')
    executeBuy(wallet, owner, { ...q, unwrapOk: wrapped !== undefined }, WITH_SOL()).catch(() => {})
    await until(() => proc.dead, 'sent and killed')
    await restart(ctx)
    await (await shelf(ctx)).resumeShelfBuys()
    assert.equal(shelfLegs()[0].status, 'confirmed')
  })

test('SOL buy: a purchase sixteen times bigger is not taken as this 10 cent purchase', async () => {
  const ctx = await setup()
  const { owner, mint } = await solMarket(ctx)
  const { quoteBuy, executeBuy } = await shelf(ctx)
  let open = false
  const wallet = { chain: 'solana:mainnet', account: ctx.wallet.account, signAndSendTransaction: () => ((open = true), new Promise(() => {})) }
  executeBuy(wallet, owner, await quoteBuy(0.1, 'SOL', mint, owner), WITH_SOL()).catch(() => {})
  await until(() => open, 'wallet open')
  await restart(ctx)
  await ledger(ctx, mint, [{ sig: 'bigger', slot: ctx.world.height, gained: 1_600_000, meta: { preBalances: [5_000_000_000], postBalances: [5_000_000_000 - 8_000_000 - 5000] } }])
  await (await shelf(ctx)).resumeShelfBuys()
  assert.equal(shelfLegs()[0].signature, '')
})

// A match may spend the amount asked plus 0.01 SOL of fees and rent, and not a lamport more.
for (const [extra, found] of [
  [10_000_000n, true],
  [10_000_001n, false],
  [1_000_000_000n, false],
])
  test(
    'SOL buy: a purchase of the right size that spends ' +
      extra +
      ' lamports on top is ' +
      (found ? 'taken' : 'not taken') +
      ' as this one',
    async () => {
      const ctx = await setup()
      const { owner, mint } = await solMarket(ctx)
      const { quoteBuy, executeBuy } = await shelf(ctx)
      let open = false
      const wallet = { chain: 'solana:mainnet', account: ctx.wallet.account, signAndSendTransaction: () => ((open = true), new Promise(() => {})) }
      const q = await quoteBuy(0.1, 'SOL', mint, owner)
      executeBuy(wallet, owner, q, WITH_SOL()).catch(() => {})
      await until(() => open, 'wallet open')
      await restart(ctx)
      const spent = BigInt(q.inAmount) + extra
      await ledger(ctx, mint, [
        {
          sig: 'on-top',
          slot: ctx.world.height,
          gained: Number(q.outAmount),
          meta: { preBalances: [5_000_000_000], postBalances: [5_000_000_000 - Number(spent)] },
        },
      ])
      await (await shelf(ctx)).resumeShelfBuys()
      assert.equal(shelfLegs()[0].signature === 'on-top', found)
    },
  )

// ---------- 8. a sale spends exactly the amount shown ----------

async function sale(tweak) {
  const ctx = await setup({ worldTweaks: (w) => (w.hold[w.mintOf('aapl')] = 200_000_000n) })
  const sell = await load(ctx, 'features/sell/util/sell.ts')
  tweak?.(ctx)
  return sell.quoteSale(ctx.wallet.account.address, ctx.world.mintOf('aapl'), { assetId: null, name: 'Apple', symbol: 'AAPLx', price: null }, { kind: 'percent', percent: 50 }, ctx.wallet)
}
for (const percent of [95n, 96n, 99n, 101n]) {
  test('sale: a route built to sell ' + percent + '% of the amount shown is refused by the bytes', async () => {
    await assert.rejects(
      sale(() => {
        const real = globalThis.fetch
        globalThis.fetch = async (url, init) => {
          const res = await real(url, init)
          if (!String(url).endsWith('/swap')) return res
          const body = await res.json()
          const wire = Buffer.from(body.swapTransaction, 'base64')
          const at = wire.indexOf(Buffer.from(le(100_000_000, 8)))
          assert.ok(at > 0)
          wire.set(le(1_000_000n * percent, 8), at)
          return reply({ ...body, swapTransaction: wire.toString('base64') })
        }
      }),
      /spends a different amount/,
    )
  })
  test('sale: a simulation that takes ' + percent + '% of the amount shown is refused by the balances', async () => {
    await assert.rejects(
      sale((ctx) =>
        lie('simulateTransaction', ({ result }) => {
          const a = result.value.accounts.find((x) => x?.owner === TOKEN22)
          a.data[0] = Buffer.from(tokenAcct(ctx.world.mintOf('aapl'), ctx.wallet.account.address, 200_000_000n - 1_000_000n * percent, TOKEN22).data[0], 'base64').toString('base64')
        }),
      ),
      /does not spend exactly the amount shown/,
    )
  })
}
test('sale: the same sale left alone is quoted, so the eight refusals above can only come from the amount', async () => {
  assert.equal((await sale()).rawIn, 100_000_000n)
})

// ---------- 9. fees and rent ----------

test('rent: a node that says one token account costs 1 SOL, and shows 1 SOL leaving, is refused', async () => {
  const ctx = await setup({ habits: ONE })
  lie('getMinimumBalanceForRentExemption', (body) => void (body.result = 1_000_000_000))
  lie('simulateTransaction', ({ result }) => void (result.value.accounts[0].lamports -= 1_000_000_000 - RENT))
  const q = await quote(ctx).catch(() => null)
  assert.equal(q, null, 'offered with rent of ' + q?.cost.rentLamports + ' lamports')
})

test('fee rise: the review of a Retry shows the higher fees and rent instead of refusing, and Retry buys from that review', async () => {
  let owned
  const { ctx, id } = await placeholder({
    habits: ONE,
    worldTweaks: (w) => (owned = w),
    afterQuote: async (c) => {
      const ata = await ataOf(c.wallet.account.address, TOKEN22, c.world.mintOf('aapl'))
      owned.existing.add(ata)
    },
  })
  ctx.world.existing.clear()
  ctx.world.rentPerByte = 6960 * 3
  lie('simulateTransaction', ({ result }) => void (result.value.accounts[0].lamports -= RENT * 2))
  const order = ctx.app.orders.getOrders().find((o) => o.id === id)
  const reviewed = await ctx.app.buy.quoteRetry(order, order.legs.map((l) => l.assetId), ctx.wallet)
  assert.ok(reviewed.legs[0].rentLamports > RENT * 2, 'the review shows the rent of ' + reviewed.legs[0].rentLamports + ' lamports')
  const done = await ctx.app.buy.retryLegs(id, ctx.wallet, reviewed)
  assert.deepEqual(done.skipped, [])
  await ctx.app.orders.settleOrder(id)
  assert.equal(landings(ctx, 'aapl'), 1)
})

for (const [what, cost, refused] of [
  ['zero', { feeLamports: 0, rentLamports: 0, newAccounts: 0 }, true],
  ['missing', undefined, true],
  ['not a number', { feeLamports: NaN, rentLamports: 0, newAccounts: 0 }, true],
])
  test('fee rise: a single buy whose approved cost is ' + what + ' does not reach the wallet', async () => {
    const ctx = await setup()
    const { quoteBuy, executeBuy } = await shelf(ctx)
    const owner = ctx.wallet.account.address
    const q = await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), owner)
    await executeBuy(ctx.wallet, owner, { ...q, cost }, APPLE).catch(() => {})
    assert.equal(ctx.wallet.calls.sign.length === 0, refused)
  })

// ---------- 10. the single-stock Buy ----------

test('single buy: an expired purchase that landed after all is found before the same stock is bought again', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.cfg('aapl').fate = 'drop') })
  const { quoteBuy, executeBuy, confirmSignature } = await shelf(ctx)
  const owner = ctx.wallet.account.address
  const get = () => quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), owner)
  const sig = await executeBuy(ctx.wallet, owner, await get(), APPLE)
  ctx.world.height += 400
  await confirmSignature(sig).catch(() => {})
  assert.equal(shelfLegs()[0].status, 'expired')
  ctx.world.landed.set(sig, { id: 'aapl', err: null, status: 'confirmed', slot: ctx.world.height })
  ctx.world.cfg('aapl').fate = 'confirm'
  await executeBuy(ctx.wallet, owner, await get(), APPLE).catch(() => {})
  assert.equal(landings(ctx, 'aapl'), 1)
})

test('single buy: a resident of a blocked country does not reach the wallet', async () => {
  const ctx = await setup({ country: 'US' })
  const { quoteBuy, executeBuy } = await shelf(ctx)
  const owner = ctx.wallet.account.address
  await executeBuy(ctx.wallet, owner, await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), owner), APPLE).catch(() => {})
  assert.equal(ctx.wallet.calls.sign.length, 0)
})

test("single buy: one wallet's unfinished purchase does not block another wallet", async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.cfg('aapl').fate = 'processed') })
  const { quoteBuy, executeBuy } = await shelf(ctx)
  const buy = async (w) => executeBuy(w, w.account.address, await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), w.account.address), APPLE)
  await buy(ctx.wallet)
  assert.ok(await buy(await makeWallet(ctx.world)))
})

// ---------- 11. fixes from the last two rounds that no other test turned red when they were removed ----------

const TABLE = kit.getBase58Decoder().decode(new Uint8Array(32).fill(77))
// Jupiter puts the owner's accounts in a lookup table. The table is honest until the simulation has passed, then it is being closed down.
function tableTurns(ctx) {
  let simulated = false
  let addresses = []
  lie('simulateTransaction', () => void (simulated = true))
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const req = init?.body ? JSON.parse(init.body) : {}
    if (req.method === 'getMultipleAccounts' && req.params[0].includes(TABLE)) {
      const info = { addresses, deactivationSlot: simulated ? '1' : '18446744073709551615', lastExtendedSlot: '1', lastExtendedSlotStartIndex: 0 }
      const table = { data: { parsed: { info, type: 'lookupTable' }, program: 'address-lookup-table', space: 120 }, executable: false, lamports: 1, owner: 'AddressLookupTab1e1111111111111111111111111', space: 120 }
      return reply({ jsonrpc: '2.0', id: req.id, result: { context: { slot: ctx.world.height }, value: [table] } })
    }
    const res = await real(url, init)
    if (!String(url).endsWith('/swap')) return res
    const body = await res.json()
    const compiled = kit.getCompiledTransactionMessageDecoder().decode(kit.getTransactionDecoder().decode(kit.getBase64Encoder().encode(body.swapTransaction)).messageBytes)
    const message = kit.decompileTransactionMessage(compiled, { lastValidBlockHeight: BigInt(body.lastValidBlockHeight) })
    addresses = [...new Set(message.instructions.flatMap((ix) => ix.accounts ?? []).filter((a) => a.role === W).map((a) => a.address))]
    const packed = kit.compressTransactionMessageUsingAddressLookupTables(message, { [TABLE]: addresses })
    return reply({ ...body, swapTransaction: kit.getBase64EncodedWireTransaction(kit.compileTransaction(packed)) })
  }
  return () => (simulated = false)
}
for (const kind of ['basket', 'single buy', 'sale'])
  test('final bytes: a ' + kind + ' whose lookup table is closed down after the simulation is refused by the check on the final bytes', async () => {
    const ctx = await setup({ habits: ONE, worldTweaks: (w) => (w.hold[w.mintOf('aapl')] = 200_000_000n) })
    const honest = tableTurns(ctx)
    const owner = ctx.wallet.account.address
    const mint = ctx.world.mintOf('aapl')
    let buy
    if (kind === 'basket') {
      const q = await quote(ctx)
      buy = () => ctx.app.buy.buyBasket(q, ctx.wallet)
    } else if (kind === 'single buy') {
      const { quoteBuy, executeBuy } = await shelf(ctx)
      const q = await quoteBuy(2, 'USDC', mint, owner)
      buy = () => executeBuy(ctx.wallet, owner, q, APPLE)
    } else {
      const { quoteSale, sellToken } = await load(ctx, 'features/sell/util/sell.ts')
      const q = await quoteSale(owner, mint, { assetId: null, name: 'Apple', symbol: 'AAPLx', price: null }, { kind: 'percent', percent: 50 }, ctx.wallet)
      buy = () => sellToken(q, ctx.wallet)
    }
    honest()
    await assert.rejects(buy(), /not an active address lookup table/)
    assert.equal(ctx.wallet.calls.sign.length, 0)
  })

test('reference: a single buy 6% above our own price is refused before the wallet opens, 4% above is bought', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy } = await shelf(ctx)
  const owner = ctx.wallet.account.address
  const q = await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), owner)
  await assert.rejects(executeBuy(ctx.wallet, owner, q, { ...APPLE, reference: 100 / 1.06 }), /above the reference price/)
  assert.equal(ctx.wallet.calls.sign.length, 0)
  assert.ok(await executeBuy(ctx.wallet, owner, q, { ...APPLE, reference: 100 / 1.04 }))
})

test('sale: a quote that pays out in another token is refused', async () => {
  await assert.rejects(sale((ctx) => (ctx.world.cfg('aapl').saleQuoteLies = { outputMint: WSOL })), /does not match this sale/)
})

test('history: a phone clock two days fast does not hide the purchase', async () => {
  const { ctx, held, resolve } = await unknownLeg()
  await land(ctx, held)
  lie('getSignaturesForAddress', ({ result }) => result.forEach((r) => (r.blockTime = Math.floor(clock.now / 1000) - 2 * 86_400)))
  const startSlot = leg('aapl').startSlot
  clock.now += 11 * MIN
  if ((await resolve(true)) === 'released') {
    ctx.wallet.behaviour = () => 'sign'
    await retry(ctx, diskOrders()[0].id, ctx.wallet)
    await ctx.app.orders.settleOrder(diskOrders()[0].id)
  }
  assert.equal(landings(ctx, 'aapl'), 1, 'saved start slot: ' + startSlot + ', bought ' + landings(ctx, 'aapl') + ' times')
})

test('storage: a disk that fails after the basket was sent does not show the basket as failed', async () => {
  const ctx = await setup({ habits: ONE })
  const q = await quote(ctx)
  let writes = 0
  disk.set = (k, v) => {
    if (k === 'basket:orders' && ++writes > 2) throw new Error('disk full')
    return Map.prototype.set.call(disk, k, v)
  }
  try {
    const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
    assert.deepEqual([ctx.world.sent.length, res.order.legs[0].status], [1, 'signed'])
  } finally {
    delete disk.set
  }
})

test('wallet: one that lists no features at all is asked to sign and send, never to only sign', async () => {
  const ctx = await setup({ habits: ONE, wallet: { caps: { max_transactions_per_request: 10, features: [] } } })
  assert.equal((await quote(ctx)).mode, 'signAndSend')
})
