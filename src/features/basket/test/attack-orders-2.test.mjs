// Reproductions for .progress/ATTACK-ORDERS-2.md. Each test states what SHOULD happen, so it is red while the defect is there.
// Copy to src/features/basket/test/attack-orders-2.test.mjs, then: node --test src/features/basket/test/attack-orders-2.test.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import {
  getBase58Decoder,
  getBase58Encoder,
  getBase64EncodedWireTransaction as wire,
  getBase64Encoder,
  getTransactionDecoder,
  signTransaction,
} from '@solana/kit'

import { ataOf, clock, diskOrders, legStates, planOf, quote, restart, setup, SRC, submit, until, retry } from './harness.mjs'
import { disk } from './mmkv-double.mjs'

const MAINNET = 'solana:mainnet'
const SEND = { max_transactions_per_request: 10, features: ['solana:signAndSendTransaction'] }
const ONE = [['aapl', 100]]
const DAY = 86_400_000
const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const leg = (id) => diskOrders().flatMap((o) => o.legs).find((l) => l.assetId === id)
const landings = (ctx, id) => [...ctx.world.landed.values()].filter((l) => l.id === id && !l.err).length
const bytes = (sig) => Uint8Array.from(getBase58Encoder().encode(sig))
const land = async (ctx, tx) => submit(ctx.world, wire(await signTransaction([ctx.wallet.signer.keyPair], tx)))

// Changes the node's answer to one method. setup() installs a clean network again for the next test.
function lie(method, change) {
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const res = await real(url, init)
    if (!init?.body || JSON.parse(init.body).method !== method) return res
    const body = await res.json()
    change(body)
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
  }
}

// A sign-and-send wallet is open when the app dies. The leg is saved with no signature. Returns the transaction the wallet still holds.
async function unknownLeg() {
  let held
  const ctx = await setup({ habits: ONE, wallet: { caps: SEND, behaviour: (txs) => ((held = txs[0]), 'hang') } })
  ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch(() => {})
  await until(() => held, 'wallet open')
  await restart(ctx)
  const { resolveUnknown } = await load(ctx, 'features/basket/util/order.ts')
  const id = diskOrders()[0].id
  return { ctx, held, id, resolve: (yes) => resolveUnknown(ctx.app.orders.orderStore, ctx.app.orders.chain, id, 'aapl', yes) }
}

// Exactly what mobile-wallet-adapter-protocol throws on Android when the user presses Back: the long text is the code, the short one the message.
const pressedBack = () =>
  Object.assign(new Error('Local association cancelled by user'), { code: 'Session not established: Local association cancelled by user' })

const SIGN = { max_transactions_per_request: 10, features: ['solana:signTransactions'] }

test('N1 basket, sign-only wallet: pressing Back sends nothing and locks nothing', async () => {
  const ctx = await setup({ habits: ONE, wallet: { caps: SIGN, behaviour: () => ({ throw: pressedBack() }) } })
  await assert.rejects(ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet), /Nothing was signed/)
  assert.deepEqual(diskOrders(), [])
  assert.equal(ctx.world.sent.length, 0)
})

test('N1 basket, sign-and-send wallet: pressing Back may still have sent, so the leg stays unknown', async () => {
  const ctx = await setup({ habits: ONE, wallet: { caps: SEND, behaviour: () => ({ throw: pressedBack() }) } })
  await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch(() => {})
  assert.equal(leg('aapl').status, 'sent')
  assert.equal(leg('aapl').signature, '')
})

test('N1 basket, sign-and-send wallet: an explicit did-not-sign answer at the first approval drops the order', async () => {
  const declined = Object.assign(new Error('User declined'), { code: -1 })
  const ctx = await setup({ habits: ONE, wallet: { caps: SEND, behaviour: () => ({ throw: declined }) } })
  await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch(() => {})
  assert.deepEqual(diskOrders(), [])
})

test('N1 single stock, sign-only wallet: Back sends nothing, saves nothing, and buying works again at once', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy, shelfStore } = await load(ctx, 'features/shelf/util/buy.ts')
  const asset = undefined
  const owner = ctx.wallet.account.address
  const q = () => quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address)
  ctx.wallet.behaviour = () => ({ throw: pressedBack() })
  await assert.rejects(executeBuy(ctx.wallet, owner, await q(), asset))
  assert.deepEqual(shelfStore.all(), [])
  ctx.wallet.behaviour = () => 'sign'
  assert.ok(await executeBuy(ctx.wallet, owner, await q(), asset))
  assert.equal(ctx.world.sent.length, 1)
})

test('N1 single stock, sign-and-send wallet: Back stays unknown and holds the stock', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy, shelfStore } = await load(ctx, 'features/shelf/util/buy.ts')
  const buy = async (signAndSendTransaction) =>
    executeBuy({ chain: MAINNET, account: ctx.wallet.account, signAndSendTransaction }, ctx.wallet.account.address, await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address), undefined)
  await assert.rejects(buy(async () => { throw pressedBack() }))
  assert.equal(shelfStore.all()[0].legs[0].status, 'sent')
  await assert.rejects(buy(async () => [new Uint8Array(64).fill(7)]), /still being confirmed/)
})

test('N2: some screen lets the user release an unknown leg', () => {
  const screens = fs.readdirSync(SRC, { recursive: true }).filter((f) => f.endsWith('.tsx'))
  assert.ok(screens.some((f) => fs.readFileSync(path.join(SRC, f), 'utf8').includes('resolveUnknown(')))
})

test('N3: a wallet-sent signature that never landed can be released after a day', async () => {
  const ctx = await setup({ habits: ONE, wallet: { caps: SEND }, worldTweaks: (w) => (w.cfg('aapl').fate = 'drop') })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  ctx.world.height += 200_000
  clock.now += DAY
  const { resolveUnknown } = await load(ctx, 'features/basket/util/order.ts')
  assert.equal(await resolveUnknown(ctx.app.orders.orderStore, ctx.app.orders.chain, res.order.id, 'aapl', true), 'released')
})

test('N4: a purchase that lands after the release is found before a retry, not bought again', async () => {
  const { ctx, held, id, resolve } = await unknownLeg()
  clock.now += 11 * 60_000
  assert.equal(await resolve(true), 'released')
  await land(ctx, held)
  ctx.wallet.behaviour = () => 'sign'
  const again = await retry(ctx, id, ctx.wallet).catch(() => null)
  if (again) await ctx.app.orders.settleOrder(id)
  assert.equal(landings(ctx, 'aapl'), 1)
})

test('N5: a single-stock buy of the same company is not taken as the basket purchase', async () => {
  const { ctx } = await unknownLeg()
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const wallet = { chain: MAINNET, account: ctx.wallet.account, signAndSendTransaction: async (txs) => [bytes(await land(ctx, txs[0]))] }
  await executeBuy(wallet, ctx.wallet.account.address, await quoteBuy(5, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address))
  await ctx.app.orders.resumePending()
  assert.equal(leg('aapl').signature, '', 'the basket leg was never sent, yet it is ' + leg('aapl').status)
})

test('N5: a sale of the same size is not taken as a purchase', async () => {
  const { ctx, held } = await unknownLeg()
  await land(ctx, held)
  lie('getTransaction', ({ result: { meta } }) => {
    ;[meta.preTokenBalances, meta.postTokenBalances] = [meta.postTokenBalances, meta.preTokenBalances]
  })
  await ctx.app.orders.resumePending()
  assert.equal(leg('aapl').signature, '', 'tokens left the wallet, yet the leg is ' + leg('aapl').status)
})

test('N6: a listed transaction that could not be read is kept for the person to decide, and keeps the leg locked until they do', async () => {
  const { ctx, held, resolve } = await unknownLeg()
  const signature = await land(ctx, held)
  lie('getTransaction', (body) => (body.result = null))
  clock.now += 11 * 60_000
  assert.equal(await resolve(false), 'ambiguous', 'the first look only shows the transaction, it never releases')
  assert.deepEqual(leg('aapl').candidates, [signature])
  assert.equal(leg('aapl').status, 'sent', 'the leg is still locked')
  assert.equal(await resolve(true), 'released', 'the person has seen it and says none of them')
  assert.deepEqual(leg('aapl').declined, [signature], 'kept apart from the leg\'s own signatures, so it is never taken as this purchase')
})

test('N7: a signature the app cannot match is never given to a company by position', async () => {
  const ctx = await setup({ wallet: { caps: SEND } })
  const { withBlockhash } = await load(ctx, 'features/basket/util/verify-swap.ts')
  // The wallet puts its own blockhash on the second transaction (aapl), sends only that one and returns one signature.
  ctx.wallet.signAndSendTransactions = async (txs) => {
    const own = getBase58Decoder().decode(new Uint8Array(32).fill(9))
    ctx.world.fresh.set(own, ctx.world.height + 150)
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(withBlockhash(wire(txs[1]), own)))
    return [bytes(await land(ctx, tx))]
  }
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.deepEqual(ctx.world.confirmedAssets(), ['aapl'])
  assert.notEqual(legStates().nflx, 'confirmed', 'nflx was never sent')
})

test('N8: an unreadable order record does not open the week for a second purchase', async () => {
  const ctx = await setup({ habits: ONE })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  disk.set('basket:orders', '{broken')
  await restart(ctx)
  await quote(ctx).then((q) => ctx.app.buy.buyBasket(q, ctx.wallet)).catch(() => {})
  assert.equal(landings(ctx, 'aapl'), 1)
})

test('N9: a node that answers from an old slot cannot expire a purchase that landed', async () => {
  const ctx = await setup({ habits: ONE })
  lie('getSignatureStatuses', ({ result }) => {
    result.context.slot = 1
    result.value = [null]
  })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  ctx.world.height += 400
  await ctx.app.orders.settleOrder(res.order.id)
  const again = await retry(ctx, res.order.id, ctx.wallet).catch(() => null)
  if (again) await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(landings(ctx, 'aapl'), 1)
})

test('N10: three slow approvals of 80 blocks each do not expire the first two', async () => {
  const ctx = await setup({ wallet: { caps: { max_transactions_per_request: 1, features: ['solana:signTransactions'] } } })
  ctx.wallet.behaviour = () => ((ctx.world.height += 80), 'sign')
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' })
})

test('N10: the seconds shown are not more than the quickest chain allows', async () => {
  const ctx = await setup()
  let left
  await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet, { onWindow: (w) => (left = w.secondsLeft) })
  assert.ok(left <= Math.floor(150 * 0.21), 'shown: ' + left)
})

test('N11: no request leaves without a time limit', async () => {
  const ctx = await setup()
  const real = globalThis.fetch
  const bare = []
  globalThis.fetch = (url, init) => {
    if (!init?.signal) bare.push(new URL(String(url)).pathname)
    return real(url, init)
  }
  await quote(ctx)
  assert.deepEqual(bare, [])
})

test('N12: a plan made on Thursday is refused as the new Friday basket', async () => {
  const ctx = await setup()
  clock.now = new Date(2026, 11, 31, 23, 59, 50).getTime()
  const plan = planOf(ctx.app)
  clock.now = new Date(2027, 0, 1, 0, 0, 10).getTime()
  await assert.rejects(ctx.app.buy.quoteBasket(plan, ctx.wallet.account.address, ctx.wallet))
})

test('N13: a purchase is found when the phone clock runs five minutes fast', async () => {
  const { ctx, held, resolve } = await unknownLeg()
  await land(ctx, held)
  const real = Math.floor(clock.now / 1000) - 300
  lie('getSignaturesForAddress', ({ result }) => result.forEach((r) => (r.blockTime = real)))
  assert.equal(await resolve(false), 'adopted')
})

test('N13: a phone clock set back an hour does not stop an expiry', async () => {
  const ctx = await setup()
  const { judge } = await load(ctx, 'features/basket/util/order.ts')
  const miss = { status: null, blockHeight: 999, searched: true }
  let l = { status: 'sent', lastValidBlockHeight: 150, misses: 0, signature: 's' }
  l = judge(l, miss, clock.now)
  for (let i = 1; i <= 5; i++) l = judge(l, miss, clock.now - 3_600_000 + i * 15_000)
  assert.equal(l.status, 'expired')
})

async function expired() {
  const ctx = await setup({ habits: ONE, worldTweaks: (w) => (w.cfg('aapl').fate = 'drop') })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  ctx.world.height += 400
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(leg('aapl').status, 'expired')
  ctx.world.cfg('aapl').fate = 'confirm'
  const old = leg('aapl').signature
  return { ctx, id: res.order.id, old, landLate: () => ctx.world.landed.set(old, { id: 'aapl', err: null, status: 'confirmed', slot: ctx.world.height }) }
}

test('N14: a replaced signature is still looked up on the next open', async () => {
  const { ctx, id, old, landLate } = await expired()
  await retry(ctx, id, ctx.wallet)
  await ctx.app.orders.settleOrder(id)
  assert.equal(leg('aapl').status, 'confirmed')
  landLate()
  await restart(ctx)
  const mark = ctx.world.calls.length
  await ctx.app.orders.resumePending()
  assert.ok(ctx.world.calls.slice(mark).some((c) => c.name === 'getSignatureStatuses' && c.params[0].includes(old)))
})

test('N14: a new basket re-reads expired legs before it buys', async () => {
  const { ctx, landLate } = await expired()
  landLate()
  await quote(ctx).then((q) => ctx.app.buy.buyBasket(q, ctx.wallet)).catch(() => {})
  assert.equal(landings(ctx, 'aapl'), 1)
})

test('N15: every signature the wallet returned is kept when recovery already filled one leg', async () => {
  const ctx = await setup({
    wallet: { caps: SEND },
    worldTweaks: (w) => {
      w.cfg('aapl').fate = 'drop'
      w.cfg('tsla').fate = 'drop'
    },
  })
  const send = ctx.wallet.signAndSendTransactions
  ctx.wallet.signAndSendTransactions = async (txs) => {
    const sigs = await send(txs)
    await ctx.app.orders.resumePending()
    return sigs
  }
  await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  assert.deepEqual(diskOrders()[0].legs.filter((l) => !l.signature).map((l) => l.assetId), [])
})

test('N16: a single-stock buy on devnet is refused before the wallet opens', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  let asked = false
  const wallet = { chain: 'solana:devnet', signAndSendTransaction: async () => ((asked = true), [new Uint8Array(64).fill(7)]) }
  await executeBuy(wallet, ctx.wallet.account.address, await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address)).catch(() => {})
  assert.equal(asked, false)
})

for (const [name, patch] of [
  ['reports no chain', { chain: undefined }],
  ['reports no chain and an account on devnet', { chain: undefined, account: { address: 'a', chains: ['solana:devnet'] } }],
  ['reports no chain and an account on mainnet and devnet', { chain: undefined, account: { address: 'a', chains: ['solana:mainnet', 'solana:devnet'] } }],
]) {
  test(`6.13: a wallet that ${name} is refused before it is asked, basket and single stock`, async () => {
    const ctx = await setup({ habits: ONE })
    const q = await quote(ctx)
    const caps = ctx.wallet.calls.caps
    const wallet = { ...ctx.wallet, ...patch, ...(patch.account ? { account: { ...ctx.wallet.account, chains: patch.account.chains } } : {}) }
    await assert.rejects(ctx.app.buy.buyBasket(q, wallet), /not on Solana mainnet/)
    assert.deepEqual([ctx.wallet.calls.sign.length, ctx.wallet.calls.signAndSend.length, ctx.wallet.calls.caps], [0, 0, caps])
    const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
    let asked = false
    const single = { ...patch, account: wallet.account, signAndSendTransaction: async () => ((asked = true), [new Uint8Array(64).fill(7)]) }
    await assert.rejects(executeBuy(single, ctx.wallet.account.address, await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address)), /not on Solana mainnet/)
    assert.equal(asked, false)
  })
}

test('6.13: an account that lists only mainnet is accepted when the wallet reports no chain', async () => {
  const ctx = await setup({ habits: ONE })
  const wallet = { ...ctx.wallet, chain: undefined, account: { ...ctx.wallet.account, chains: ['solana:mainnet'] } }
  const res = await ctx.app.buy.buyBasket(await quote(ctx), wallet)
  assert.ok(res.order.legs.length > 0)
})

// ---------- Lead decisions 2 and 3: single-buy cost and window inside the engine, fee rise as a code ----------

const fresh = async (ctx) => {
  const owner = ctx.wallet.account.address
  const buy = await load(ctx, 'features/shelf/util/buy.ts')
  const basket = await load(ctx, 'features/basket/util/buy-basket.ts')
  const stock = ctx.world.mintOf('aapl')
  const asked = []
  const wallet = { chain: MAINNET, account: ctx.wallet.account, signAndSendTransaction: async () => (asked.push(1), [new Uint8Array(64).fill(7)]) }
  return { owner, buy, basket, stock, asked, wallet }
}

test('7.3 single buy: the quote carries the network fee and the account rent the network reports', async () => {
  const ctx = await setup()
  const { owner, buy, stock } = await fresh(ctx)
  const q = await buy.quoteBuy(2, 'USDC', stock, owner)
  assert.ok(q.cost.feeLamports > 0 && q.cost.rentLamports > 0 && q.cost.newAccounts >= 1, JSON.stringify(q.cost))
  ctx.world.existing.add(await ataOf(owner, 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', stock))
  const again = await buy.quoteBuy(2, 'USDC', stock, owner)
  assert.deepEqual([again.cost.rentLamports, again.cost.newAccounts], [0, 0], 'an account that exists costs no rent')
})

test('7.3 single buy: a rise of a fifth is bought, one lamport more is refused with the fee-rise code before the wallet is asked', async () => {
  const ctx = await setup()
  const { owner, buy, basket, stock, asked, wallet } = await fresh(ctx)
  const q = await buy.quoteBuy(2, 'USDC', stock, owner)
  const real = q.cost.feeLamports + q.cost.rentLamports
  const approved = Math.ceil((real * 5) / 6)
  const over = { ...q, cost: { ...q.cost, feeLamports: approved - 1, rentLamports: 0 } }
  await assert.rejects(buy.executeBuy(wallet, owner, over, undefined), (e) => basket.isFeeRise(e) && e.code === 'fees-rose' && e instanceof basket.BasketError)
  assert.equal(asked.length, 0)
  const edge = { ...q, cost: { ...q.cost, feeLamports: approved, rentLamports: 0 } }
  await buy.executeBuy(wallet, owner, edge, undefined)
  assert.equal(asked.length, 1)
})

test('7.3 single buy: onWindow tells how long the approval stays open before the wallet opens', async () => {
  const ctx = await setup()
  const { owner, buy, stock } = await fresh(ctx)
  const q = await buy.quoteBuy(2, 'USDC', stock, owner)
  const seen = []
  await buy.executeBuy(ctx.wallet, owner, q, undefined, (until) => seen.push({ until, asked: ctx.wallet.calls.sign.length + ctx.wallet.calls.signAndSend.length }))
  assert.equal(seen.length, 1)
  assert.equal(seen[0].asked, 0, 'told before the wallet opened')
  assert.ok(seen[0].until > Date.now() && seen[0].until - Date.now() <= 150 * 400 + 1000, 'about the life of a blockhash: ' + (seen[0].until - Date.now()))
})

test('7.3 basket: fees that rose past a fifth throw the fee-rise code, not only text', async () => {
  const ctx = await setup()
  const { owner, basket } = await fresh(ctx)
  for (const id of ['nflx', 'aapl', 'tsla']) ctx.world.existing.add(await ataOf(owner, 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', ctx.world.mintOf(id)))
  const q = await quote(ctx)
  ctx.world.existing.clear()
  await assert.rejects(ctx.app.buy.buyBasket(q, ctx.wallet), (e) => basket.isFeeRise(e) && e.code === 'fees-rose' && e instanceof basket.FeeRise)
  assert.equal(ctx.wallet.calls.sign.length, 0)
})

test('N17: an unfinished single-stock buy survives fifty later ones', async () => {
  const ctx = await setup()
  const { shelfStore } = await load(ctx, 'features/shelf/util/buy.ts')
  const order = (id, status) => ({ id, week: id, owner: 'o', createdAt: 1, legs: [{ assetId: id, mint: id, status, signature: '' }] })
  shelfStore.save(order('open', 'sent'))
  for (let i = 0; i < 50; i++) shelfStore.save(order('done' + i, 'confirmed'))
  assert.ok(shelfStore.all().some((o) => o.id === 'open'))
})

test('N1 basket, sign-and-send wallet: "not submitted" (-4) may still have sent, so the leg stays unknown', async () => {
  const notSubmitted = Object.assign(new Error('Not submitted'), { code: -4 })
  const ctx = await setup({ habits: ONE, wallet: { caps: SEND, behaviour: () => ({ throw: notSubmitted }) } })
  await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet).catch(() => {})
  assert.equal(leg('aapl').status, 'sent')
  assert.equal(leg('aapl').signature, '')
})

test('N16: a basket on devnet is refused before the wallet opens', async () => {
  const ctx = await setup({ habits: ONE })
  let asked = false
  ctx.wallet.behaviour = () => ((asked = true), 'sign')
  const q = await quote(ctx)
  ctx.wallet.chain = 'solana:devnet'
  await assert.rejects(ctx.app.buy.buyBasket(q, ctx.wallet), /not on Solana mainnet/)
  assert.equal(asked, false)
  assert.deepEqual(diskOrders(), [])
})

// The wallet shows a transaction by what it did. One that lands at the right company but moved the wrong amount is not this leg's purchase.
async function landedWith(change) {
  const { ctx, held } = await unknownLeg()
  const { USDC } = await load(ctx, 'features/basket/util/verify-swap.ts')
  await land(ctx, held)
  lie('getTransaction', ({ result: { meta } }) => change(meta, USDC, ctx.world.mintOf('aapl')))
  await ctx.app.orders.resumePending()
  return leg('aapl')
}
const move = (rows, mint, by) => {
  for (const r of rows.filter((x) => x.mint === mint)) {
    const next = BigInt(r.uiTokenAmount.amount) + BigInt(by)
    r.uiTokenAmount = { ...r.uiTokenAmount, amount: String(next < 0n ? 0n : next) }
  }
}
const spent = (meta, USDC) =>
  meta.preTokenBalances.filter((r) => r.mint === USDC).reduce((s, r) => s + BigInt(r.uiTokenAmount.amount), 0n) -
  meta.postTokenBalances.filter((r) => r.mint === USDC).reduce((s, r) => s + BigInt(r.uiTokenAmount.amount), 0n)

test('N5: a landing that spent a tenth of the leg is not its purchase', async () => {
  const l = await landedWith((meta, USDC) => move(meta.postTokenBalances, USDC, (spent(meta, USDC) * 9n) / 10n))
  assert.equal(l.signature, '', 'adopted: ' + l.status)
})

test('N5: a landing that spent twice the leg is not its purchase', async () => {
  const l = await landedWith((meta, USDC) => move(meta.postTokenBalances, USDC, -spent(meta, USDC)))
  assert.equal(l.signature, '', 'adopted: ' + l.status)
})

test('N5: a landing that brought in almost none of the company is not its purchase', async () => {
  const l = await landedWith((meta, USDC, mint) => {
    const got = meta.postTokenBalances.filter((r) => r.mint === mint).reduce((s, r) => s + BigInt(r.uiTokenAmount.amount), 0n) -
      meta.preTokenBalances.filter((r) => r.mint === mint).reduce((s, r) => s + BigInt(r.uiTokenAmount.amount), 0n)
    move(meta.postTokenBalances, mint, -((got * 9n) / 10n))
  })
  assert.equal(l.signature, '', 'adopted: ' + l.status)
})

test('N5: the real landing is adopted, so the three tests above can only fail by the amounts', async () => {
  const l = await landedWith(() => {})
  assert.notEqual(l.signature, '')
  assert.equal(l.status, 'confirmed')
})

test('N8: an unreadable single-stock record stops the next single-stock buy before the wallet opens', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const owner = ctx.wallet.account.address
  assert.ok(await executeBuy(ctx.wallet, owner, await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), owner)))
  disk.set('shelf-buys:orders', '{broken')
  await restart(ctx)
  const again = await load(ctx, 'features/shelf/util/buy.ts')
  const sent = ctx.world.sent.length
  await assert.rejects(again.executeBuy(ctx.wallet, owner, await again.quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), owner)), /could not be read/)
  assert.equal(ctx.world.sent.length, sent)
  assert.equal(disk.get('shelf-buys:orders.unreadable'), '{broken')
})

test('N7: a landing that another saved order already owns is not given to the unknown leg', async () => {
  const { ctx } = await unknownLeg()
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const micros = leg('aapl').micros
  const wallet = { chain: MAINNET, account: ctx.wallet.account, signAndSendTransaction: async (txs) => [bytes(await land(ctx, txs[0]))] }
  await executeBuy(wallet, ctx.wallet.account.address, await quoteBuy(micros / 1_000_000, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address))
  await ctx.app.orders.resumePending()
  assert.equal(leg('aapl').signature, '', 'the basket leg took the single-stock purchase: ' + leg('aapl').status)
})

test('N15: a recovered purchase keeps the signature the wallet returned as an earlier attempt of the same leg', async () => {
  const ctx = await setup({ wallet: { caps: SEND }, worldTweaks: (w) => (w.cfg('aapl').fate = 'drop') })
  const { withBlockhash } = await load(ctx, 'features/basket/util/verify-swap.ts')
  const send = ctx.wallet.signAndSendTransactions
  let replaced
  let returned
  ctx.wallet.signAndSendTransactions = async (txs) => {
    returned = await send(txs)
    const own = getBase58Decoder().decode(new Uint8Array(32).fill(9))
    ctx.world.fresh.set(own, ctx.world.height + 150)
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(withBlockhash(wire(txs[1]), own)))
    ctx.world.cfg('aapl').fate = 'confirm'
    replaced = await land(ctx, tx)
    await ctx.app.orders.resumePending()
    return returned
  }
  await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  const aapl = leg('aapl')
  assert.equal(aapl.signature, replaced)
  assert.ok(aapl.prevSignatures.includes(getBase58Decoder().decode(returned[1])), 'the wallet signature is lost')
})
