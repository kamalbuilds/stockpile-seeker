// Ruling 5 and 11 against the real buy modules: a fresh blockhash before every approval, late signatures never sent, the seconds left shown,
// and the single-stock Buy saved before the wallet opens and resumed after a restart.
import assert from 'node:assert/strict'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'
import {
  getCompiledTransactionMessageDecoder,
  getBase64EncodedWireTransaction,
  signTransaction,
} from '@solana/kit'

import { diskOrders, kill, legStates, quote, restart, SRC, setup, submit, until } from './harness.mjs'
import { disk } from './mmkv-double.mjs'

const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const tokenOf = (tx) => getCompiledTransactionMessageDecoder().decode(tx.messageBytes).lifetimeToken
const shelfDisk = () => JSON.parse(disk.get('shelf-buys:orders') ?? '[]')

test('fresh blockhash: every transaction the wallet is asked to sign carries a blockhash read from the node just before, and its saved limit is that node limit', async () => {
  const ctx = await setup()
  const { world, wallet } = ctx
  const tokens = []
  wallet.behaviour = (txs) => (tokens.push(txs.map(tokenOf)), 'sign')
  world.onCall = (c) => {
    if (c.name === 'getLatestBlockhash') world.height += 30
  }
  const res = await ctx.app.buy.buyBasket(await quote(ctx), wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(tokens.flat().length, 3)
  for (const t of tokens.flat()) {
    assert.ok(world.fresh.has(t), 'a blockhash the node never issued reached the wallet')
    assert.ok(!world.swaps.has(t), 'the blockhash Jupiter put in the swap reached the wallet')
  }
  const limits = diskOrders()[0].legs.map((l) => l.lastValidBlockHeight)
  assert.deepEqual(
    limits,
    tokens.flat().map((t) => world.fresh.get(t)),
  )
  assert.equal(world.freshCount, 2, 'one read to prove the reviewed swaps, one for the approval')
  const reads = world.calls.filter((c) => c.name === 'getLatestBlockhash')
  assert.equal(reads.length, 2)
  assert.ok(reads.every((r) => r.params[0].commitment === 'confirmed'), 'the blockhash is read at confirmed commitment')
  assert.ok(tokens.flat().every((t) => t === [...world.fresh.keys()].at(-1)), 'the wallet gets the newest one')
})

test('fresh blockhash: a wallet that signs and sends is asked with a blockhash read from the node just before, and its saved limit is that node limit', async () => {
  const ctx = await setup({ wallet: { caps: { max_transactions_per_request: 10, features: ['solana:signAndSendTransaction'] } } })
  const { world, wallet } = ctx
  const tokens = []
  wallet.behaviour = (txs) => (tokens.push(...txs.map(tokenOf)), 'sign')
  const res = await ctx.app.buy.buyBasket(await quote(ctx), wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(tokens.length, 3)
  for (const t of tokens) {
    assert.ok(world.fresh.has(t), 'a blockhash the node never issued reached the wallet')
    assert.ok(!world.swaps.has(t), 'the blockhash Jupiter put in the swap reached the wallet')
  }
  assert.equal(world.freshCount, 2)
  assert.deepEqual(
    diskOrders()[0].legs.map((l) => l.lastValidBlockHeight),
    tokens.map((t) => world.fresh.get(t)),
  )
})

test('fresh blockhash: three approvals read the node three times, each right before its own approval', async () => {
  const ctx = await setup({
    wallet: { caps: { max_transactions_per_request: 1, features: ['solana:signTransactions'] } },
  })
  const { world, wallet } = ctx
  const seen = []
  wallet.behaviour = (txs) => (seen.push({ freshAtAsk: world.freshCount, tokens: txs.map(tokenOf) }), 'sign')
  const res = await ctx.app.buy.buyBasket(await quote(ctx), wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.deepEqual(
    seen.map((s) => s.freshAtAsk),
    // The first read is for the proof of the reviewed swaps.
    [2, 3, 4],
  )
  assert.equal(new Set(seen.flatMap((s) => s.tokens)).size, 3)
})

test('late signature: an approval left open past the limit is recorded expired, nothing is sent, and the result says every leg was not bought', async () => {
  const ctx = await setup()
  const { world, wallet } = ctx
  wallet.behaviour = () => ({ wait: Promise.resolve().then(() => (world.height += 400)) })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), wallet)
  assert.equal(world.sent.length, 0, 'a transaction past its limit was sent')
  assert.deepEqual(legStates(), { nflx: 'expired', aapl: 'expired', tsla: 'expired' })
  assert.equal(res.complete, false)
  assert.deepEqual(res.skipped.map((s) => s.assetId).sort(), ['aapl', 'nflx', 'tsla'])
  assert.match(res.skipped[0].reason, /time ran out/)
  const heights = world.calls.filter((c) => c.name === 'getBlockHeight')
  assert.ok(heights.length >= 1)
  for (const c of heights) assert.equal(c.params[0].commitment, 'confirmed', 'a late approval is judged at confirmed height')
})

test('seconds left: the approval window is announced before the wallet opens, once per approval, within the 60 second life of a blockhash', async () => {
  const ctx = await setup()
  const { wallet } = ctx
  const announced = []
  let announcedWhenAsked = -1
  wallet.behaviour = () => ((announcedWhenAsked = announced.length), 'sign')
  const res = await ctx.app.buy.buyBasket(await quote(ctx), wallet, { onWindow: (w) => announced.push(w) })
  await ctx.app.orders.settleOrder(res.order.id)
  assert.equal(announcedWhenAsked, 1)
  assert.equal(announced.length, 1)
  assert.deepEqual(announced[0].assetIds, ['nflx', 'aapl', 'tsla'])
  assert.ok(
    Number.isInteger(announced[0].secondsLeft) && announced[0].secondsLeft > 0 && announced[0].secondsLeft <= 60,
  )
})

// ---------- the single-stock Buy ----------

const shelfWallet = (ctx, onSend) => ({
  calls: 0,
  chain: 'solana:mainnet',
  account: ctx.wallet.account,
  async signAndSendTransaction(txs) {
    this.calls++
    return onSend(txs)
  },
})
const landed = async (ctx, tx) => {
  const signed = await signTransaction([ctx.wallet.signer.keyPair], tx)
  const sig = await submit(ctx.world, getBase64EncodedWireTransaction(signed))
  return sig
}

test('single-stock buy: the buy is on disk with its limit before the wallet opens, and the wallet gets a fresh blockhash', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const q = await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address)
  let onDisk
  let token
  const wallet = shelfWallet(ctx, async (txs) => {
    onDisk = shelfDisk()
    token = tokenOf(txs[0])
    return [new Uint8Array(64).fill(7)]
  })
  await executeBuy(wallet, ctx.wallet.account.address, q)
  assert.equal(onDisk.length, 1)
  const l = onDisk[0].legs[0]
  assert.deepEqual([l.status, l.walletSent, l.signature, l.mint], ['sent', true, '', ctx.world.mintOf('aapl')])
  assert.equal(l.lastValidBlockHeight, ctx.world.fresh.get(token))
  assert.ok(ctx.world.fresh.has(token))
})

test('single-stock buy: the app is killed after the wallet sent, the buy is found again after the restart and confirmed, and a second buy is refused meanwhile', async () => {
  const ctx = await setup()
  const mint = ctx.world.mintOf('aapl')
  const first = await load(ctx, 'features/shelf/util/buy.ts')
  const q = await first.quoteBuy(2, 'USDC', mint, ctx.wallet.account.address)
  let sent = false
  const wallet = shelfWallet(ctx, async (txs) => {
    await landed(ctx, txs[0])
    kill()
    sent = true
    return new Promise(() => {})
  })
  void first.executeBuy(wallet, ctx.wallet.account.address, q).catch(() => undefined)
  await until(() => sent, 'wallet sent and the app was killed')
  assert.deepEqual(
    shelfDisk()[0].legs.map((l) => [l.status, l.signature]),
    [['sent', '']],
  )
  await restart(ctx)
  const second = await load(ctx, 'features/shelf/util/buy.ts')
  await assert.rejects(
    second.executeBuy(
      shelfWallet(ctx, async () => []),
      ctx.wallet.account.address,
      q,
    ),
    /still being confirmed/,
  )
  await second.resumeShelfBuys()
  await until(() => shelfDisk()[0].legs[0].status === 'confirmed', 'buy confirmed after restart')
  assert.ok(shelfDisk()[0].legs[0].signature, 'the signature was found in the wallet history')
})

test('single-stock buy: a wallet that signed nothing releases the stock for a new try', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const q = await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address)
  const declined = shelfWallet(ctx, async () => {
    throw Object.assign(new Error('User declined'), { code: -1 })
  })
  await assert.rejects(executeBuy(declined, ctx.wallet.account.address, q))
  assert.equal(shelfDisk()[0].legs[0].status, 'failed')
  const ok = shelfWallet(ctx, async () => [new Uint8Array(64).fill(7)])
  assert.ok(await executeBuy(ok, ctx.wallet.account.address, q))
})
