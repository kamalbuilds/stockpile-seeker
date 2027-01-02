import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ataOf, builtSwap, clock, diskOrders, legStates, quote, refuses, setup, signedRoute, sigsByAsset, retry } from './harness.mjs'

const TOKEN22 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const ALL = { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' }
const settle = (ctx, res) => ctx.app.orders.settleOrder(res.order.id)
const tslaFailed = (reason) => {
  const l = diskOrders()[0].legs.find((x) => x.assetId === 'tsla')
  assert.equal(l.status, 'failed')
  assert.equal(l.signature, '', 'a leg nobody signed has no signature')
  assert.equal(l.tx, '', 'a leg nobody signed carries no transaction that could ever be sent')
  assert.match(l.error, reason)
}
const untouched = (ctx) => {
  assert.deepEqual(diskOrders(), [], 'nothing was saved')
  assert.equal(ctx.world.sent.length, 0, 'nothing was sent')
}

test('mixed results: confirmed, rejected on chain and never landed each get their own real status', async () => {
  const ctx = await setup({
    worldTweaks: (w) => {
      w.cfg('tsla').fate = 'fail'
      w.cfg('tsla').err = 'InsufficientFundsForFee'
      w.cfg('aapl').fate = 'drop'
    },
  })
  const q = await quote(ctx)
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'sent', tsla: 'failed' })
  const legs = Object.fromEntries(diskOrders()[0].legs.map((l) => [l.assetId, l]))
  assert.match(legs.tsla.error, /^The network rejected this purchase\. No stock was bought, only the network fee was paid\.$/)
  assert.ok(legs.tsla.rejection, 'the raw network code is kept in its own field')
  assert.equal(legs.aapl.status, 'sent', 'a signature the chain has not shown is pending, never failed')
  assert.equal(legs.nflx.error, null)
  await refuses(ctx, quote(ctx), /already bought or in progress/)

  // Only the failed leg is offered. The pending one is never rebought.
  ctx.world.cfg('tsla').fate = 'confirm'
  const before = sigsByAsset(ctx.world)
  const again = await retry(ctx, res.order.id, ctx.wallet)
  await settle(ctx, again)
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'sent', tsla: 'confirmed' })
  assert.deepEqual(ctx.wallet.calls.sign, [['nflx', 'aapl', 'tsla'], ['tsla']], 'the wallet was asked about the failed leg only')
  const after = sigsByAsset(ctx.world)
  assert.deepEqual(after.nflx, before.nflx)
  assert.deepEqual(after.aapl, before.aapl, 'the pending leg kept its one signature')
  assert.equal(after.tsla.length, 2, 'the failed leg has its old signature and one new one')
  const tsla = diskOrders()[0].legs.find((l) => l.assetId === 'tsla')
  assert.equal(tsla.attempt, 1)
  assert.deepEqual(tsla.prevSignatures, [legs.tsla.signature])
  assert.notEqual(tsla.signature, legs.tsla.signature)
})

test('BUG: a swap that fails on chain with a program error (slippage, Custom 6001) is recorded as failed, not left sent and locked forever', async () => {
  const ctx = await setup({
    worldTweaks: (w) => {
      w.cfg('tsla').fate = 'fail'
    },
  })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await settle(ctx, res)
  const tsla = diskOrders()[0].legs.find((l) => l.assetId === 'tsla')
  assert.equal(tsla.status, 'failed', 'status stayed ' + tsla.status + ' with error: ' + tsla.error)
  assert.match(tsla.error, /^The network rejected this purchase/)
})

for (const code of [-1, -2, -3, -5, 'ERROR_WALLET_NOT_FOUND', 'ERROR_ASSOCIATION_CANCELLED']) {
  test('wallet declines (code ' + code + '): nothing is saved or sent and the same basket can be bought straight after', async () => {
    const ctx = await setup({ wallet: { behaviour: () => ({ throw: Object.assign(new Error('declined'), { code }) }) } })
    const q = await quote(ctx)
    await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /^Nothing was signed in your wallet\.$/)
    untouched(ctx)
    ctx.wallet.behaviour = () => 'sign'
    const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
    await settle(ctx, res)
    assert.deepEqual(legStates(), ALL)
  })
}

test('wallet stops with an unknown error: the message says it stopped and nothing is saved or sent', async () => {
  const ctx = await setup({ wallet: { behaviour: () => ({ throw: Object.assign(new Error('socket closed'), { code: 77 }) }) } })
  const q = await quote(ctx)
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /^Your wallet stopped before confirming: socket closed$/)
  untouched(ctx)
})

test('wallet declines the second approval: the first approved legs are saved, sent and bought, the declined leg is reported', async () => {
  const ctx = await setup({
    wallet: { caps: { max_transactions_per_request: 2, features: ['solana:signTransactions'] }, behaviour: (_t, { request }) => (request === 2 ? 'decline' : 'sign') },
  })
  const q = await quote(ctx)
  assert.equal(q.approvals, 2)
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  assert.deepEqual(res.skipped.map((s) => s.assetId), ['tsla'])
  assert.match(res.skipped[0].reason, /Nothing was signed in your wallet/)
  assert.deepEqual(diskOrders()[0].legs.map((l) => l.assetId), ['nflx', 'aapl', 'tsla'], 'the declined leg stays on the order')
  tslaFailed(/Nothing was signed in your wallet/)
  assert.deepEqual(ctx.world.sentAssets().sort(), ['aapl', 'nflx'], 'the declined leg was never sent')
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed', tsla: 'failed' })
  assert.equal(res.complete, false, 'a basket with a declined leg is never reported bought')
})

test('BUG: a leg whose approval was declined is recorded as a failed leg of the order, so it can be retried this period', async () => {
  const ctx = await setup({
    wallet: { caps: { max_transactions_per_request: 2, features: ['solana:signTransactions'] }, behaviour: (_t, { request }) => (request === 2 ? 'decline' : 'sign') },
  })
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await settle(ctx, res)
  // The basket is now locked by its two bought legs: a new quote is refused, and retry only sees legs that are in the order.
  await refuses(ctx, quote(ctx), /already bought or in progress/)
  assert.equal(legStates().tsla, 'failed', 'tsla was approved by nobody: it should be a failed leg that retryLegs can offer')
})

test('BUG: a leg refused at buy time is recorded as a failed leg of the order, so it can be retried this period', async () => {
  const ctx = await setup()
  const q = await quote(ctx)
  ctx.world.cfg('nflx').simErr = { InstructionError: [0, 'Custom'] }
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  assert.deepEqual(res.skipped.map((s) => s.assetId), ['nflx'])
  assert.equal(legStates().nflx, 'failed', 'nflx was refused before signing: after a restart the app has no record that it was never bought')
  const skipped = diskOrders()[0].legs.find((l) => l.assetId === 'nflx')
  assert.deepEqual([skipped.signature, skipped.tx], ['', ''], 'a skipped leg holds no transaction')
  assert.match(skipped.error, /fail on chain/)
  assert.equal(res.complete, false, 'a basket with a skipped leg is never reported bought')
  assert.deepEqual(ctx.wallet.calls.sign, [['aapl', 'tsla']], 'the wallet was never asked about the skipped leg')
  assert.ok(!ctx.world.sentAssets().includes('nflx'))
  ctx.world.cfg('nflx').simErr = undefined
  const retried = await retry(ctx, res.order.id, ctx.wallet)
  await settle(ctx, retried)
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' })
  assert.equal(ctx.world.sentAssets().filter((a) => a === 'nflx').length, 1)
})

test('wallet returns fewer transactions than it was given: nothing is saved or sent', async () => {
  const ctx = await setup({ wallet: { behaviour: () => ({ fewer: 2 }) } })
  const q = await quote(ctx)
  await assert.rejects(ctx.app.buy.buyBasket(q, ctx.wallet), (e) => e instanceof ctx.app.buy.BasketError)
  untouched(ctx)
})

test('wallet returns fewer transactions: the message is plain language, not a JavaScript error', async () => {
  const ctx = await setup({ wallet: { behaviour: () => ({ fewer: 2 }) } })
  const q = await quote(ctx)
  const err = await ctx.app.buy.buyBasket(q, ctx.wallet).catch((e) => e)
  assert.doesNotMatch(err.message, /undefined|Cannot read|TypeError/, 'BUG: the user is shown: ' + err.message)
})

test('wallet returns fewer transactions on the second approval: the first approval stays bought, the rest is reported, no short transaction is sent', async () => {
  const ctx = await setup({
    wallet: { caps: { max_transactions_per_request: 2, features: ['solana:signTransactions'] }, behaviour: (_t, { request }) => (request === 2 ? { fewer: 0 } : 'sign') },
  })
  const q = await quote(ctx)
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  assert.deepEqual(res.skipped.map((s) => s.assetId), ['tsla'])
  assert.match(res.skipped[0].reason, /signed 0 of 1 transactions, so nothing was sent/)
  assert.deepEqual(diskOrders()[0].legs.map((l) => l.assetId), ['nflx', 'aapl', 'tsla'])
  tslaFailed(/signed 0 of 1 transactions/)
  assert.deepEqual(ctx.world.sentAssets().sort(), ['aapl', 'nflx'], 'no short transaction was sent')
  assert.equal(res.complete, false, 'a basket with a leg the wallet did not sign is never reported bought')
})

test('altered transaction: a wallet that changes one leg gets nothing sent at all', async () => {
  const ctx = await setup({ wallet: { behaviour: () => ({ alter: 1 }) } })
  const q = await quote(ctx)
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /changed a transaction, so nothing was sent/)
  untouched(ctx)
})

test('altered transaction: transactions returned in a different order than they were given are refused', async () => {
  const ctx = await setup({ wallet: { behaviour: () => 'reorder' } })
  const q = await quote(ctx)
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /changed a transaction, so nothing was sent/)
  untouched(ctx)
})

test('altered transaction on the second approval: the altered one is never sent, the first approval is kept', async () => {
  const ctx = await setup({
    wallet: { caps: { max_transactions_per_request: 2, features: ['solana:signTransactions'] }, behaviour: (_t, { request }) => (request === 2 ? { alter: 0 } : 'sign') },
  })
  const q = await quote(ctx)
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  assert.deepEqual(res.skipped.map((s) => s.assetId), ['tsla'])
  assert.match(res.skipped[0].reason, /changed a transaction/)
  assert.deepEqual(ctx.world.sentAssets().sort(), ['aapl', 'nflx'], 'the altered transaction never left the app')
  assert.deepEqual(diskOrders()[0].legs.map((l) => l.assetId), ['nflx', 'aapl', 'tsla'])
  tslaFailed(/changed a transaction/)
  assert.equal(res.complete, false, 'a basket with an altered leg is never reported bought')
})

test('low USDC: refused with a plain message before the wallet is asked, and exactly enough passes', async () => {
  const ctx = await setup()
  const q = await quote(ctx)
  assert.equal(q.balances.usdcMicros, 1_000_000_000)
  ctx.world.usdc = 4_000_000
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /^You need \$5\.00 USDC and have \$4\.00\.$/)
  assert.equal(ctx.wallet.calls.sign.length, 0)
  untouched(ctx)
  ctx.world.usdc = 4_999_999
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /You need/)
  untouched(ctx)
  ctx.world.usdc = 5_000_000
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  assert.deepEqual(legStates(), ALL)
})

test('low SOL: refused with a plain message before the wallet is asked, and exactly enough for fees and rent passes', async () => {
  const ctx = await setup()
  const q = await quote(ctx)
  assert.equal(q.cost.totalLamports, 3 * 5090 + 3 * 2_039_280)
  ctx.world.lamports = q.cost.totalLamports - 1
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /^You need 0\.00613 SOL for network fees and account rent and have 0\.00613\.$/)
  assert.equal(ctx.wallet.calls.sign.length, 0)
  untouched(ctx)
  ctx.world.lamports = q.cost.totalLamports
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  assert.deepEqual(legStates(), ALL)
})

test('rent: an account that already exists is not charged, so a smaller SOL balance is enough', async () => {
  const ctx = await setup()
  await quote(ctx)
  const owner = ctx.wallet.account.address
  for (const id of ['nflx', 'aapl', 'tsla']) ctx.world.existing.add(await ataOf(owner, TOKEN22, ctx.world.mintOf(id)))
  const q = await quote(ctx)
  assert.equal(q.cost.rentLamports, 0)
  assert.equal(q.cost.newAccounts, 0)
  ctx.world.lamports = 3 * 5090
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  assert.deepEqual(legStates(), ALL)
})

test('failing simulation at quote time: the leg is dropped with its reason, the budget is re-split exactly, and its transaction is never signed', async () => {
  const ctx = await setup({
    worldTweaks: (w) => {
      w.cfg('nflx').simErr = { InstructionError: [0, 'Custom'] }
    },
  })
  const q = await quote(ctx)
  assert.deepEqual(q.dropped.map((d) => d.assetId), ['nflx'])
  assert.match(q.dropped[0].reason, /would fail on chain right now, so it was stopped before signing/)
  assert.ok(!q.legs.some((l) => l.assetId === 'nflx'))
  assert.equal(q.legs.reduce((s, l) => s + l.micros, 0), 5_000_000)
  assert.equal(q.budgetMicros, 5_000_000)
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  assert.ok(!ctx.wallet.calls.sign.flat().includes('nflx'))
  assert.ok(!ctx.world.sentAssets().includes('nflx'))
  assert.ok(Object.values(legStates()).every((s) => s === 'confirmed'))
})

test('failing simulation at buy time: that leg is skipped with its reason, the others go ahead', async () => {
  const ctx = await setup()
  const q = await quote(ctx)
  ctx.world.cfg('aapl').simErr = { InstructionError: [0, 'Custom'] }
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  assert.deepEqual(res.skipped.map((s) => s.assetId), ['aapl'])
  assert.match(res.skipped[0].reason, /would fail on chain/)
  const onDisk = diskOrders()[0].legs.find((l) => l.assetId === 'aapl')
  assert.equal(onDisk?.status, 'failed', 'the skipped leg is on the order')
  assert.match(onDisk.error, /would fail on chain/)
  assert.deepEqual(ctx.wallet.calls.sign, [['nflx', 'tsla']])
  assert.deepEqual(ctx.world.sentAssets().sort(), ['nflx', 'tsla'])
})

test('failing simulation of every leg at buy time: nothing is signed', async () => {
  const ctx = await setup()
  const q = await quote(ctx)
  for (const id of ['nflx', 'aapl', 'tsla']) ctx.world.cfg(id).simErr = { InstructionError: [0, 'Custom'] }
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /^No leg could be bought right now: /)
  assert.equal(ctx.wallet.calls.sign.length, 0)
  untouched(ctx)
})

test('a transaction the verifier refuses at quote time drops the leg, and at buy time skips that leg only with its reason, the others go ahead', async () => {
  const ctx = await setup()
  ctx.world.cfg('aapl').tamper = 'amount'
  const q = await quote(ctx)
  assert.match(q.dropped.find((d) => d.assetId === 'aapl').reason, /spends a different amount/)
  ctx.world.cfg('aapl').tamper = null
  const ok = await quote(ctx)
  assert.deepEqual(ok.legs.map((l) => l.assetId), ['nflx', 'aapl', 'tsla'])
  // What is signed is what was reviewed, so the only way to a hostile swap now is one put into the review itself.
  ctx.world.cfg('tsla').tamper = 'payer'
  const { txBase64 } = await builtSwap(ctx, ctx.world.mintOf('tsla'), ok.legs[2].micros)
  const res = await ctx.app.buy.buyBasket({ ...ok, legs: ok.legs.map((l) => (l.assetId === 'tsla' ? { ...l, txBase64 } : l)) }, ctx.wallet)
  assert.deepEqual(res.skipped.map((s) => s.assetId), ['tsla'])
  assert.match(res.skipped[0].reason, /needs a signature from someone other than you/)
  assert.deepEqual(ctx.wallet.calls.sign.flat(), ['nflx', 'aapl'])
  assert.equal(res.complete, false)
})

test('price moved between quote and buy: a leg that would pay under its reviewed least is skipped, exactly the least is bought, and the floor signed is the one shown', async () => {
  const ctx = await setup()
  const q = await quote(ctx)
  const shown = q.legs.find((l) => l.assetId === 'nflx')
  assert.equal(BigInt(shown.minOut), (BigInt(shown.outAmount) * 99n) / 100n)
  assert.ok(Math.abs(shown.minShares - shown.shares * 0.99) < 1e-12)
  ctx.world.cfg('nflx').priceNow = 0.9899
  const worse = await ctx.app.buy.buyBasket(q, ctx.wallet)
  assert.deepEqual(worse.skipped.map((s) => s.assetId), ['nflx'])
  assert.match(worse.skipped[0].reason, /would fail on chain right now/)
  await settle(ctx, worse)
  assert.deepEqual(ctx.world.sentAssets().sort(), ['aapl', 'tsla'])

  const ctx2 = await setup()
  const q2 = await quote(ctx2)
  ctx2.world.cfg('nflx').priceNow = 0.99
  const asked = ctx2.world.capture.quote.length
  const edge = await ctx2.app.buy.buyBasket(q2, ctx2.wallet)
  assert.deepEqual(edge.skipped, [])
  assert.equal(ctx2.world.capture.quote.length, asked, 'Jupiter is not asked again after the review')
  await settle(ctx2, edge)
  assert.deepEqual(legStates(), ALL)
  for (const l of diskOrders()[0].legs) {
    const ix = signedRoute(l.tx)
    const was = q2.legs.find((x) => x.assetId === l.assetId)
    assert.deepEqual([ix.out, (ix.out * (10_000n - ix.slip)) / 10_000n], [BigInt(was.outAmount), BigInt(was.minOut)], l.assetId)
  }
})

test('a leg whose review shows more than its bytes promise is not bought', async () => {
  const ctx = await setup()
  const q = await quote(ctx)
  const more = { ...q, legs: q.legs.map((l) => (l.assetId === 'nflx' ? { ...l, minOut: String(BigInt(l.minOut) + 1n) } : l)) }
  const res = await ctx.app.buy.buyBasket(more, ctx.wallet)
  assert.match(res.skipped.find((s) => s.assetId === 'nflx').reason, /not what the review showed/)
  assert.ok(!ctx.wallet.calls.sign.flat().includes('nflx'))
})

test('price impact: a leg over 1% is dropped from the quote, exactly 1% stays', async () => {
  const ctx = await setup({
    worldTweaks: (w) => {
      w.cfg('nflx').impact = '0.0101'
      w.cfg('aapl').impact = '0.01'
    },
  })
  const q = await quote(ctx)
  assert.match(q.dropped.find((d) => d.assetId === 'nflx').reason, /would move the price 1\.01%, over the 1% limit/)
  assert.ok(q.legs.some((l) => l.assetId === 'aapl'))
  assert.equal(q.legs.reduce((s, l) => s + l.micros, 0), 5_000_000)
})

test('a company with no route or no live quote is dropped with the reason, never replaced silently', async () => {
  const ctx = await setup({
    worldTweaks: (w) => {
      w.cfg('nflx').noRoute = true
      w.shelf.aapl.buyable = false
      w.shelf.aapl.reason = 'Pool is too thin'
      delete w.shelf.tsla
    },
  })
  const q = await quote(ctx)
  const why = Object.fromEntries(q.dropped.map((d) => [d.assetId, d.reason]))
  assert.match(why.nflx, /^No route for this token right now/)
  assert.equal(why.aapl, 'Pool is too thin')
  assert.equal(why.tsla, 'No live quote for this company right now')
  assert.equal(q.legs.reduce((s, l) => s + l.micros, 0), 5_000_000)
})

test('nothing buyable: the quote says why for each company', async () => {
  const ctx = await setup({
    worldTweaks: (w) => {
      for (const id of ['nflx', 'aapl', 'tsla', 'sp500']) w.shelf[id].buyable = false
      w.shelf.nflx.reason = 'Pool is too thin'
    },
  })
  await refuses(ctx, quote(ctx), /^Nothing in this basket can be bought right now\..*Pool is too thin/)
})

test('consent: when the only company fails at quote time the index takes its dollars, the review lists it by plain name with its amount, and exactly that is bought', async () => {
  const ctx = await setup({
    habits: [['nflx', 300]],
    worldTweaks: (w) => {
      w.cfg('nflx').simErr = { InstructionError: [0, 'Custom'] }
    },
  })
  const q = await quote(ctx)
  assert.deepEqual(q.dropped.map((d) => d.assetId), ['nflx'])
  assert.deepEqual(q.legs.map((l) => [l.assetId, l.micros]), [['sp500', 5_000_000]])
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  assert.deepEqual(ctx.world.sentAssets(), ['sp500'])
})

test('consent: when the index fails too, the refusal names it as the S&P 500 index, with single full stops', async () => {
  const ctx = await setup({
    habits: [['nflx', 300]],
    worldTweaks: (w) => {
      w.cfg('nflx').simErr = { InstructionError: [0, 'Custom'] }
      w.cfg('sp500').simErr = { InstructionError: [0, 'Custom'] }
    },
  })
  await refuses(ctx, quote(ctx), /^Nothing in this basket can be bought right now\. .*S&P 500 index: .*before signing\.$/)
  await refuses(ctx, quote(ctx), /^(?!.*SPDR)(?!.*\.\.)/s)
})

test('gates: a blocked country, a skipped basket, a company set to never, a stale quote, another wallet and a new period all stop the buy before the wallet', async () => {
  const ctx = await setup()
  const q = await quote(ctx)

  ctx.app.spend.setCountry('US')
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /Buying is not available in your country/)
  await refuses(ctx, quote(ctx), /Buying is not available in your country/)
  ctx.app.spend.setCountry('AE')

  ctx.app.spend.skipWeek(q.week)
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /You skipped this basket/)
  ctx.app.spend.unskipWeek(q.week)

  ctx.app.spend.neverBuy('aapl')
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /company you chose never to buy/)
  const dropped = await quote(ctx)
  assert.ok(!dropped.legs.some((l) => l.assetId === 'aapl'))
  assert.equal(dropped.dropped[0].reason, 'You chose never to buy this company')
  ctx.app.spend.allowAgain('aapl')

  const other = { ...ctx.wallet, account: { address: ctx.world.mintOf('nflx') } }
  await refuses(ctx, ctx.app.buy.buyBasket(q, other), /not the one this basket was made for/)

  clock.now = q.at + 120_001
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /quote is out of date/)
  clock.now = new Date(2027, 0, 1, 0, 0, 1).getTime()
  await refuses(ctx, ctx.app.buy.buyBasket({ ...q, at: clock.now }, ctx.wallet), /belongs to an earlier period/)

  assert.equal(ctx.wallet.calls.sign.length, 0)
  untouched(ctx)
})

test('a quote exactly 120 seconds old is still good', async () => {
  const ctx = await setup()
  const q = await quote(ctx)
  clock.now = q.at + 120_000
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  assert.deepEqual(legStates(), ALL)
})

test('the unspent share: with spend that matches no company the S&P 500 token takes at most a fifth, and legs add up to the budget', async () => {
  const ctx = await setup({ habits: [['nflx', 300], [null, 300]] })
  const q = await quote(ctx)
  assert.deepEqual(q.legs.map((l) => [l.assetId, l.kind, l.micros]), [['nflx', 'company', 4_000_000], ['sp500', 'index', 1_000_000]])
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  assert.deepEqual(legStates(), { nflx: 'confirmed', sp500: 'confirmed' })
})

test('the same quote cannot be bought twice: the second try is refused before the wallet is asked, and nothing is sent again', async () => {
  const ctx = await setup()
  const q = await quote(ctx)
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await settle(ctx, res)
  await refuses(ctx, ctx.app.buy.buyBasket(q, ctx.wallet), /already bought or in progress/)
  assert.equal(ctx.wallet.calls.sign.length, 1)
  assert.equal(ctx.world.sent.length, 3)
  assert.equal(diskOrders().length, 1)
})
