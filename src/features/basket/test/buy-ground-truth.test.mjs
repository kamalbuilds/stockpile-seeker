// Ruling 4: every swap is proven before signing. The fake chain answers the engine's own balance reads, and a leg's sim mode bends
// exactly one thing about what the simulation reports. Each flow test needs the wallet never to be asked for the bent leg.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'

import { getBase64Encoder, getCompiledTransactionMessageDecoder, getTransactionDecoder } from '@solana/kit'

import { ataOf, builtSwap, diskOrders, legStates, quote, SRC, setup, USDC, retry } from './harness.mjs'

const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const ALL = { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' }
const settle = (ctx, res) => ctx.app.orders.settleOrder(res.order.id)
const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)

// [sim mode, what the verifier says about it]. aapl is the bent leg; its output account is new to the wallet, as the default catalog makes it.
const BENT = [
  ['wrongDebit', /does not spend exactly the amount shown/],
  ['missingCredit', /pays out less than the minimum shown/],
  ['lowCredit', /pays out less than the minimum shown/],
  ['creditMinMinus1', /pays out less than the minimum shown/],
  ['newDelegate', /changes who controls one of your token accounts/],
  ['closed', /closes one of your token accounts/],
  ['closeAuthority', /gives someone else control of a new token account/],
  ['outDelegate', /gives someone else control of a new token account/],
  ['newOwner', /pays out less than the minimum shown/],
  ['otherTokenDrop', /take another token out of your wallet/],
  ['solDrain', /take more SOL than the fees and account rent shown/],
  ['solDrainOne', /take more SOL than the fees and account rent shown/],
  ['unreadable', /could not be read/],
  ['shortAccounts', /an account could not be read/],
]

// ---------- the double is faithful: the engine's own ground-truth check accepts the honest swap and names each bend ----------

async function groundTruth(ctx, id, { existing = false } = {}) {
  const { world } = ctx
  const owner = ctx.wallet.account.address
  const mint = world.mintOf(id)
  if (existing) {
    world.existing.add(await ataOf(owner, TOKEN22, mint))
  }
  const [{ verifyBuySwap, checkGroundTruth }, { mainnetRpc }] = await Promise.all([
    load(ctx, 'features/basket/util/verify-swap.ts'),
    load(ctx, 'features/wallet/data-access/mainnet-rpc.ts'),
  ])
  const micros = 2_000_000
  const { txBase64, outAmount } = await builtSwap(ctx, mint, micros)
  const x = { txBase64, owner, outMint: mint, micros, outAmount, rpc: mainnetRpc }
  const v = await verifyBuySwap(x)
  return checkGroundTruth(x, v)
}

test('fake chain: the honest swap passes the engine ground-truth check and the user receives the quoted amount', async () => {
  const ctx = await setup()
  const res = await groundTruth(ctx, 'aapl')
  assert.equal(res.received, 2_000_000n)
  const again = await groundTruth(await setup(), 'aapl', { existing: true })
  assert.equal(again.received, 2_000_000n)
})

test('fake chain: exactly the minimum shown is received and exactly the fees plus rent leave, and both are accepted', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.cfg('aapl').sim = 'creditMin') })
  assert.equal((await groundTruth(ctx, 'aapl')).received, 1_980_000n)
})

for (const [mode, why] of BENT) {
  test('fake chain: a simulation showing ' + mode + ' is refused by the engine ground-truth check', async () => {
    const ctx = await setup({ worldTweaks: (w) => (w.cfg('aapl').sim = mode) })
    await assert.rejects(groundTruth(ctx, 'aapl'), (e) => e.constructor.name === 'SwapVerifyError' && why.test(e.message), String(why))
  })
}

for (const mode of ['outDelegate', 'closeAuthority']) {
  test('fake chain: ' + mode + ' on an output account the wallet already had is refused as a change of control', async () => {
    const ctx = await setup({ worldTweaks: (w) => (w.cfg('aapl').sim = mode) })
    await assert.rejects(groundTruth(ctx, 'aapl', { existing: true }), /changes who controls one of your token accounts/)
  })
}

test('fake chain: a network fee that cannot be read refuses', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.feeUnreadable = true) })
  await assert.rejects(groundTruth(ctx, 'aapl'), /network fee could not be read/)
})

// ---------- the flow: a bent simulation stops that leg before the wallet is asked ----------

// 4,000,000 left for the companies, split 2 : 1.5 as before; aapl's 1,500,000 is worth 30% of the budget, so the S&P leg takes its cap of 1,000,000.
const SPLIT_WITHOUT_AAPL = { nflx: 2_285_714, tsla: 1_714_286, sp500: 1_000_000 }

for (const [mode, why] of BENT.filter(([m]) => m !== 'creditMinMinus1' && m !== 'solDrainOne')) {
  test('quote time: a simulation showing ' + mode + ' drops the leg with the verifier reason, and the wallet is never asked to sign it', async () => {
    const ctx = await setup({ worldTweaks: (w) => (w.cfg('aapl').sim = mode) })
    const q = await quote(ctx)
    assert.deepEqual(q.dropped.map((d) => d.assetId), ['aapl'])
    assert.match(q.dropped[0].reason, why)
    assert.deepEqual(
      Object.fromEntries(q.legs.map((l) => [l.assetId, l.micros])),
      SPLIT_WITHOUT_AAPL,
      'the dropped share moves to the S&P leg, a fifth of the budget at most, and the rest is re-split over the companies that remain',
    )
    assert.equal(q.legs.reduce((s, l) => s + l.micros, 0), 5_000_000, 'the legs add up to the budget exactly')
    assert.equal(ctx.wallet.calls.sign.length, 0, 'the user sees this split before the wallet is asked')
    const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
    await settle(ctx, res)
    assert.deepEqual(ctx.wallet.calls.sign, [['nflx', 'tsla', 'sp500']])
    assert.deepEqual(ctx.world.sentAssets().sort(), ['nflx', 'sp500', 'tsla'])
    assert.deepEqual(legStates(), { nflx: 'confirmed', tsla: 'confirmed', sp500: 'confirmed' })
    assert.ok(!ctx.world.sentAssets().includes('aapl') && !diskOrders()[0].legs.some((l) => l.assetId === 'aapl'), 'the bent leg was never signed or saved')
  })

  test('buy time: a simulation that turns into ' + mode + ' after the quote never reaches the wallet', async () => {
    const ctx = await setup({ worldTweaks: (w) => (w.cfg('aapl').touches = true) })
    const q = await quote(ctx)
    ctx.world.cfg('aapl').sim = mode
    let res
    let refused
    try {
      res = await ctx.app.buy.buyBasket(q, ctx.wallet)
    } catch (e) {
      refused = e
    }
    if (refused) assert.ok(refused.constructor.name === 'SwapVerifyError' && why.test(refused.message), 'refused for the right reason: ' + refused.message)
    else {
      assert.deepEqual(res.skipped.map((s) => s.assetId), ['aapl'])
      assert.match(res.skipped[0].reason, why)
      await settle(ctx, res)
    }
    assert.ok(!ctx.wallet.calls.sign.flat().includes('aapl'), 'the bent transaction was never put in front of the wallet')
    assert.ok(!ctx.world.sentAssets().includes('aapl'))
    assert.ok(!diskOrders().some((o) => o.legs.some((l) => l.assetId === 'aapl' && l.signature)))
  })
}

test('boundaries: exactly the minimum shown is accepted, one base unit less and one lamport over the fees are refused', async () => {
  const at = await setup({ worldTweaks: (w) => (w.cfg('aapl').sim = 'creditMin') })
  const ok = await quote(at)
  assert.ok(ok.legs.some((l) => l.assetId === 'aapl'), 'exactly the minimum is a good swap')
  const res = await at.app.buy.buyBasket(ok, at.wallet)
  await settle(at, res)
  assert.deepEqual(legStates(), ALL)

  for (const mode of ['creditMinMinus1', 'solDrainOne']) {
    const ctx = await setup({ worldTweaks: (w) => (w.cfg('aapl').sim = mode) })
    const q = await quote(ctx)
    assert.deepEqual(q.dropped.map((d) => d.assetId), ['aapl'], mode)
  }
})

test('every leg bent, the S&P leg too: nothing can be bought and the wallet is never opened', async () => {
  const ctx = await setup({
    worldTweaks: (w) => {
      w.cfg('nflx').sim = 'wrongDebit'
      w.cfg('aapl').sim = 'missingCredit'
      w.cfg('tsla').sim = 'newDelegate'
      w.cfg('sp500').sim = 'otherTokenDrop'
    },
  })
  await assert.rejects(quote(ctx), /Nothing in this basket can be bought right now/)
  assert.equal(ctx.wallet.calls.sign.length, 0)
  assert.deepEqual(diskOrders(), [])
  assert.equal(ctx.world.sent.length, 0)
})

test('every company bent: the quote is the S&P alone for the whole budget, shown with what was dropped, and nothing is bought until the user approves', async () => {
  const ctx = await setup({
    worldTweaks: (w) => {
      w.cfg('nflx').sim = 'wrongDebit'
      w.cfg('aapl').sim = 'missingCredit'
      w.cfg('tsla').sim = 'newDelegate'
    },
  })
  const q = await quote(ctx)
  assert.deepEqual(q.legs.map((l) => [l.assetId, l.micros]), [['sp500', 5_000_000]])
  assert.equal(q.budgetMicros, 5_000_000)
  assert.deepEqual(q.dropped.map((d) => d.assetId).sort(), ['aapl', 'nflx', 'tsla'])
  assert.equal(ctx.wallet.calls.sign.length, 0, 'a quote opens no wallet')
  assert.equal(ctx.world.sent.length, 0, 'a quote sends nothing')
  assert.deepEqual(diskOrders(), [], 'a quote saves no order')
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  assert.deepEqual(ctx.wallet.calls.sign, [['sp500']])
  assert.deepEqual(ctx.world.sentAssets(), ['sp500'])
  assert.deepEqual(legStates(), { sp500: 'confirmed' })
})

test('a network fee the node cannot report refuses every leg before signing', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.feeUnreadable = true) })
  await assert.rejects(quote(ctx), /Nothing in this basket can be bought right now.*(network fee could not be read|Could not read the network fee)/)
  assert.equal(ctx.wallet.calls.sign.length, 0)
  assert.equal(ctx.world.sent.length, 0)
})

test('the simulation is asked about the wallet itself: its SOL, its USDC account and the output account, after a read of the same accounts', async () => {
  const ctx = await setup()
  const q = await quote(ctx)
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  const owner = ctx.wallet.account.address
  const usdcAta = await ataOf(owner, TOKEN, USDC)
  const sims = ctx.world.capture.simulate
  assert.ok(sims.length >= 3)
  for (const s of sims) {
    const asked = s.config.accounts?.addresses ?? []
    const outAta = await ataOf(owner, TOKEN22, ctx.world.mintOf(s.id))
    for (const want of [owner, usdcAta, outAta]) assert.ok(asked.includes(want), s.id + ' simulation does not ask for ' + want)
  }
  const reads = ctx.world.calls.filter((c) => c.name === 'getMultipleAccounts' && c.params[0].includes(usdcAta))
  assert.ok(reads.length >= 3, 'the balances before the swap were read for every leg')
})

test('retry: a simulation that bends the replacement transaction stops it before the wallet is asked', async () => {
  const ctx = await setup({
    worldTweaks: (w) => {
      w.cfg('aapl').fate = 'drop'
      w.freshValidFor = 0
    },
  })
  ctx.world.onCall = (c) => {
    if (c.name === 'getEpochInfo' && c.n === 1) ctx.world.height = 1001
  }
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await settle(ctx, res)
  ctx.world.onCall = undefined
  assert.equal(legStates().aapl, 'expired')
  ctx.world.cfg('aapl').fate = 'confirm'
  ctx.world.freshValidFor = undefined
  ctx.world.cfg('aapl').sim = 'wrongDebit'
  const sentBefore = ctx.world.sent.length
  await assert.rejects(retry(ctx, res.order.id, ctx.wallet), /does not spend exactly the amount shown|No leg could be bought right now/)
  assert.equal(ctx.wallet.calls.sign.length, 1, 'the wallet was asked once, for the first basket')
  assert.equal(ctx.world.sent.length, sentBefore)
  assert.equal(legStates().aapl, 'expired')
})

// ---------- the single-stock Buy button: shelf/util/buy.ts executeBuy ----------

function walletDouble(ctx) {
  const calls = []
  return { calls, account: ctx.wallet.account, chain: 'solana:mainnet', signAndSendTransaction: async (txs, slot) => (calls.push({ txs, slot }), [new Uint8Array(64).fill(7)]) }
}
async function shelfBuy(ctx) {
  const mint = ctx.world.mintOf('aapl')
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const q = await quoteBuy(2, 'USDC', mint, ctx.wallet.account.address)
  const wallet = walletDouble(ctx)
  return { wallet, run: () => executeBuy(wallet, ctx.wallet.account.address, q) }
}

test('single-stock buy: an honest swap reaches the wallet once', async () => {
  const ctx = await setup()
  const { wallet, run } = await shelfBuy(ctx)
  assert.ok(await run())
  assert.equal(wallet.calls.length, 1)
})

for (const [label, tweak] of [
  ['a simulation showing wrongDebit', (w) => (w.cfg('aapl').sim = 'wrongDebit')],
  ['a simulation showing missingCredit', (w) => (w.cfg('aapl').sim = 'missingCredit')],
  ['a simulation showing newDelegate', (w) => (w.cfg('aapl').sim = 'newDelegate')],
  ['a simulation that fails', (w) => (w.cfg('aapl').simErr = { InstructionError: [0, 'Custom'] })],
]) {
  test('single-stock buy: ' + label + ' is refused before the wallet is asked', async () => {
    const ctx = await setup()
    const { wallet, run } = await shelfBuy(ctx)
    tweak(ctx.world)
    await assert.rejects(run())
    assert.equal(wallet.calls.length, 0, 'executeBuy put an unchecked transaction in front of the wallet')
  })
}

// The swap arrives with the price, so a hostile one is refused when it is quoted, and again if it is put in the quote after the review.
for (const [label, tamper, why] of [
  ["an account opened at another wallet's cost, so a second signature", 'payer', /signature from someone other than you/],
  ['a different amount than the quote', 'amount', /spends a different amount/],
]) {
  test('single-stock buy: ' + label + ' is refused when quoted, and when swapped in after the review', async () => {
    const hostile = await setup({ worldTweaks: (w) => (w.cfg('aapl').tamper = tamper) })
    await assert.rejects(shelfBuy(hostile), why)
    const ctx = await setup()
    const owner = ctx.wallet.account.address
    const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
    const q = await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), owner)
    ctx.world.cfg('aapl').tamper = tamper
    const { txBase64 } = await builtSwap(ctx, ctx.world.mintOf('aapl'), 2_000_000)
    assert.notEqual(txBase64, q.txBase64)
    const wallet = walletDouble(ctx)
    await assert.rejects(executeBuy(wallet, owner, { ...q, txBase64 }), why)
    await assert.rejects(executeBuy(wallet, owner, { ...q, txBase64: undefined }), /has no purchase to sign/)
    assert.equal(wallet.calls.length, 0)
  })
}

test('single-stock buy: a swap that takes another token of the wallet is refused when it is quoted', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.cfg('aapl').sim = 'otherTokenDrop') })
  await assert.rejects(shelfBuy(ctx), /take another token out of your wallet/)
})

test('single-stock buy: what the wallet is asked to sign is the swap that was reviewed, and Jupiter is not asked again', async () => {
  const ctx = await setup()
  const owner = ctx.wallet.account.address
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const q = await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), owner)
  const asked = ctx.world.capture.quote.length
  const wallet = walletDouble(ctx)
  await executeBuy(wallet, owner, q)
  assert.equal(ctx.world.capture.quote.length, asked)
  const message = (tx) => getCompiledTransactionMessageDecoder().decode(tx.messageBytes)
  const [reviewed, signed] = [message(getTransactionDecoder().decode(getBase64Encoder().encode(q.txBase64))), message(wallet.calls[0].txs[0])]
  assert.notEqual(signed.lifetimeToken, reviewed.lifetimeToken, 'the blockhash is a fresh one')
  assert.deepEqual({ ...signed, lifetimeToken: 0 }, { ...reviewed, lifetimeToken: 0 }, 'nothing else changed')
})

// ---------- no code path may sign a swap that skipped the checks ----------

const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name)
    if (d.isDirectory()) return d.name === 'test' || d.name === 'node_modules' ? [] : walk(p)
    return /\.(ts|tsx)$/.test(d.name) && !/\.test\./.test(d.name) ? [p] : []
  })
// A file that hands user-supplied bytes to the wallet on purpose (the developer tools screen) is not a swap path.
const NOT_A_SWAP = ['features/wallet/util/execute-wallet-sign-transaction.tsx', 'features/wallet/util/execute-wallet-sign-and-send-transaction.tsx']
const SIGNS = /\.(signTransactions?|signAndSendTransactions?)\(|signAndSendTransactionMessageWithSigners\(/

test('no source file hands a transaction to the wallet unless it runs both the static check and the simulated balance check', () => {
  const files = walk(path.join(SRC, 'features')).map((f) => [path.relative(SRC, f), fs.readFileSync(f, 'utf8')])
  const signers = files.filter(([rel, text]) => SIGNS.test(text) && !NOT_A_SWAP.includes(rel))
  assert.ok(signers.some(([rel]) => rel.endsWith('basket/util/buy-basket.ts')), 'the scan finds the basket signer')
  const unchecked = signers.filter(([, text]) => !(/\bverifyBuySwap\b/.test(text) && /\bcheckGroundTruth\b/.test(text))).map(([rel]) => rel)
  assert.deepEqual(unchecked, [], 'these files sign a swap without both checks')
})
