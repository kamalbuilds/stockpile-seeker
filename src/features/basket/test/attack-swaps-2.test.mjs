// Ruling 7: swap checks round 2. Each test drives the real buy modules against the fake chain and a hostile Jupiter, and needs the wallet never to be asked.
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { test } from 'node:test'

import { ataOf, clock, legStates, quote, SRC, setup, retry } from './harness.mjs'

const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)
const walletDouble = (ctx) => {
  const calls = []
  return { calls, account: ctx.wallet.account, chain: 'solana:mainnet', signAndSendTransaction: async (txs, slot) => (calls.push({ txs, slot }), [new Uint8Array(64).fill(7)]) }
}
const OTHER = 'XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB'

// ---------- N1: the quote must be for the request ----------

test('N1 single stock: a quote that takes fifty times the dollars asked for never reaches the wallet', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.cfg('aapl').quoteLies = { inAmount: '100000000' }) })
  const { quoteBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  await assert.rejects(quoteBuy(2, 'USDC', ctx.world.mintOf('aapl')), /not for what you asked/)
})

test('N1 single stock: a quote that names another output token never reaches the wallet', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.cfg('aapl').quoteLies = { outputMint: OTHER }) })
  const { quoteBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  await assert.rejects(quoteBuy(2, 'USDC', ctx.world.mintOf('aapl')), /not for what you asked/)
})

test('N1 single stock: a quote object handed to the buy with a bigger amount is refused before the wallet', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const q = await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address)
  const wallet = walletDouble(ctx)
  await assert.rejects(executeBuy(wallet, ctx.wallet.account.address, { ...q, inAmount: '100000000' }), /not for what was asked/)
  assert.equal(wallet.calls.length, 0)
})

test('N1 single stock: the screen can show the exact amount taken', async () => {
  const ctx = await setup()
  const { quoteBuy, amountPaid } = await load(ctx, 'features/shelf/util/buy.ts')
  assert.equal(amountPaid(await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'))), '$2.00 USDC')
})

test('N1 basket: a quote that takes more than the leg is dropped with its reason when the basket is quoted', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.cfg('aapl').quoteLies = { inAmount: '100000000' }) })
  const q = await quote(ctx)
  assert.ok(!q.legs.some((l) => l.assetId === 'aapl'), 'the leg with the lying quote was offered')
  assert.match(q.dropped.find((d) => d.assetId === 'aapl').reason, /not for what you asked/)
})

// ---------- N2: version 0 only, and the fee is exactly what the instructions ask for ----------

const flipVersion = (to) => {
  const real = globalThis.fetch
  globalThis.fetch = async (u, i) => {
    const res = await real(u, i)
    if (!String(u).endsWith('/swap')) return res
    const body = await res.json()
    const wire = Buffer.from(body.swapTransaction, 'base64')
    wire[1 + 64 * wire[0]] = to
    return new Response(JSON.stringify({ ...body, swapTransaction: wire.toString('base64') }), { status: 200 })
  }
}

for (const [label, byte] of [['version 1', 0x81], ['a legacy message', 0x01]]) {
  test('N2: ' + label + ' is refused before the wallet is asked', async () => {
    const ctx = await setup()
    const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
    const q = await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address)
    flipVersion(byte)
    const wallet = walletDouble(ctx)
    await assert.rejects(executeBuy(wallet, ctx.wallet.account.address, q), /not a version 0 transaction/)
    assert.equal(wallet.calls.length, 0)
  })
}

test('N2: a node fee of three SOL is refused, the fee limit is 0.002 SOL', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const q = await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address)
  ctx.world.extraFee = 3_000_000_000
  const wallet = walletDouble(ctx)
  await assert.rejects(executeBuy(wallet, ctx.wallet.account.address, q), /over the 2000000 limit/)
  assert.equal(wallet.calls.length, 0)
})

test('N2: a node fee that is not the signature fee plus the priority fee in the instructions is refused', async () => {
  const ctx = await setup()
  const { quoteBuy, executeBuy } = await load(ctx, 'features/shelf/util/buy.ts')
  const q = await quoteBuy(2, 'USDC', ctx.world.mintOf('aapl'), ctx.wallet.account.address)
  ctx.world.extraFee = 1000
  const wallet = walletDouble(ctx)
  await assert.rejects(executeBuy(wallet, ctx.wallet.account.address, q), /not the fee its instructions ask for/)
  assert.equal(wallet.calls.length, 0)
})

test('N2: the honest fee, signature plus priority, is accepted and the fee is counted once', async () => {
  const ctx = await setup()
  const q = await quote(ctx)
  assert.ok(q.legs.every((l) => l.feeLamports === undefined || l.feeLamports <= 5090 + 0))
  assert.equal(q.legs.length, 3)
})

// ---------- N8 (app side): the independent price must exist, be dated, and be at most four days old by the service's clock or the chain's ----------

const DAY = 86_400_000
const dropReason = (q, id) => q.dropped.find((d) => d.assetId === id)?.reason
const stampOf = (ctx, ms) => new Date(ms).toISOString()

test('N8: a leg with no independent price is dropped with its reason, not bought at its own quoted price', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.shelf.aapl.reference = null) })
  const q = await quote(ctx)
  assert.ok(!q.legs.some((l) => l.assetId === 'aapl'), 'a leg without a reference was offered')
  assert.match(dropReason(q, 'aapl'), /no independent price/)
  assert.ok(['nflx', 'tsla'].every((id) => q.legs.some((l) => l.assetId === id)))
})

test('N8: a leg whose price has no date is dropped', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.shelf.aapl.referenceAt = null) })
  const q = await quote(ctx)
  assert.ok(!q.legs.some((l) => l.assetId === 'aapl'))
  assert.match(dropReason(q, 'aapl'), /has no date/)
})

test('N8: a price five days old by the service clock is dropped, three days old is bought', async () => {
  const stale = await setup()
  stale.world.shelf.aapl.referenceAt = stampOf(stale, clock.now - 5 * DAY)
  const q5 = await quote(stale)
  assert.ok(!q5.legs.some((l) => l.assetId === 'aapl'))
  assert.match(dropReason(q5, 'aapl'), /more than 4 days old/)
  const fresh = await setup()
  fresh.world.shelf.aapl.referenceAt = stampOf(fresh, clock.now - 3 * DAY)
  assert.ok((await quote(fresh)).legs.some((l) => l.assetId === 'aapl'))
})

test('N8: the phone clock does not decide the age: a phone ten days ahead of the service keeps a fresh price, a phone ten days behind does not make a stale one fresh', async () => {
  const ahead = await setup()
  ahead.world.serverNow = clock.now - 10 * DAY
  for (const id of ['nflx', 'aapl', 'tsla']) ahead.world.shelf[id].referenceAt = stampOf(ahead, ahead.world.serverNow - 3_600_000)
  ahead.world.shelf.sp500.referenceAt = stampOf(ahead, ahead.world.serverNow - 3_600_000)
  assert.ok((await quote(ahead)).legs.some((l) => l.assetId === 'aapl'))
  const behind = await setup()
  behind.world.serverNow = clock.now + 10 * DAY
  await assert.rejects(quote(behind), /more than 4 days old/)
})

test('N8: with no Date header the chain time is used: a price stale by the chain is dropped even when the phone thinks it is fresh', async () => {
  const ctx = await setup({
    worldTweaks: (w) => {
      w.noServerDate = true
      w.chainNow = clock.now + 10 * DAY
    },
  })
  await assert.rejects(quote(ctx), /more than 4 days old/)
})

test('N8: with no Date header and honest chain time the fresh price is accepted', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.noServerDate = true) })
  assert.ok((await quote(ctx)).legs.some((l) => l.assetId === 'aapl'))
})

test('N8: with no Date header and no readable chain time the leg is dropped, never bought on the phone clock', async () => {
  const ctx = await setup({
    worldTweaks: (w) => {
      w.noServerDate = true
      w.chainNow = null
    },
  })
  await assert.rejects(quote(ctx), /Could not read the time/)
})

async function lostAapl() {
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
  await ctx.app.orders.settleOrder(res.order.id)
  ctx.world.onCall = undefined
  ctx.world.cfg('aapl').fate = 'confirm'
  ctx.world.freshValidFor = undefined
  return { ctx, res }
}

for (const [label, tweak, re] of [
  ['no price', (ctx) => (ctx.world.shelf.aapl.reference = null), /no reference price/],
  ['no date', (ctx) => (ctx.world.shelf.aapl.referenceAt = null), /no reference price/],
  ['a price five days old', (ctx) => (ctx.world.shelf.aapl.referenceAt = stampOf(ctx, clock.now - 5 * DAY)), /no reference price/],
]) {
  test('N8: retry of an expired leg with ' + label + ' is refused before the wallet is asked again', async () => {
    const { ctx, res } = await lostAapl()
    tweak(ctx)
    const signs = ctx.wallet.calls.sign.length
    await assert.rejects(retry(ctx, res.order.id, ctx.wallet), re)
    assert.equal(ctx.wallet.calls.sign.length, signs)
  })
}

// ---------- N5 and N6: the spend range and the rent, as the node reports them ----------

test('N5: a swap that takes 95% of the dollars shown is offered, 94% is dropped, and neither can take more', async () => {
  const ok = await setup({ worldTweaks: (w) => (w.cfg('aapl').sim = 'spend95') })
  assert.ok((await quote(ok)).legs.some((l) => l.assetId === 'aapl'))
  const low = await setup({ worldTweaks: (w) => (w.cfg('aapl').sim = 'spend94') })
  const q = await quote(low)
  assert.ok(!q.legs.some((l) => l.assetId === 'aapl'))
  assert.match(dropReason(q, 'aapl'), /does not spend exactly the amount shown/)
  const more = await setup({ worldTweaks: (w) => (w.cfg('aapl').sim = 'wrongDebit') })
  assert.match(dropReason(await quote(more), 'aapl'), /does not spend exactly the amount shown/)
})

test('N5: a leg that fails the check at buy time is skipped with its reason and the others are still bought', async () => {
  const ctx = await setup()
  const q = await quote(ctx)
  ctx.world.cfg('aapl').sim = 'spend94'
  const res = await ctx.app.buy.buyBasket(q, ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.match(res.skipped.find((s) => s.assetId === 'aapl').reason, /does not spend exactly the amount shown/)
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'failed', tsla: 'confirmed' })
  assert.ok(!ctx.wallet.calls.sign.flat().includes('aapl'))
})

test('N6: rent comes from the node: a node that says an account costs less rent than the swap takes refuses the leg', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.rentPerByte = 3480) })
  await assert.rejects(quote(ctx), /take more SOL than the fees and account rent shown/)
})

test('N6: a node that cannot say what rent is refuses the leg', async () => {
  const ctx = await setup({ worldTweaks: (w) => (w.rpcDown = new Set(['getMinimumBalanceForRentExemption'])) })
  await assert.rejects(quote(ctx), /rent for a new account could not be read/)
})

// ---------- N4, N7 and N10 on the bytes of a swap ----------

const kit = await import('@solana/kit')
const V = await import('../util/verify-swap.ts')
const { address, AccountRole } = kit
const ACC = { W: AccountRole.WRITABLE, WS: AccountRole.WRITABLE_SIGNER, R: AccountRole.READONLY }
const P = {
  compute: address('ComputeBudget111111111111111111111111111111'),
  ata: address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'),
  jup: address('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'),
  token: address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'),
  token22: address('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'),
  system: address('11111111111111111111111111111111'),
}
const MINT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh'
const le = (n, len) => Uint8Array.from({ length: len }, (_, i) => Number((BigInt(n) >> BigInt(8 * i)) & 255n))
const cat = (...p) => Uint8Array.from(p.flatMap((x) => [...x]))
const owner = (await kit.generateKeyPairSigner()).address
const stranger = (await kit.generateKeyPairSigner()).address
const outAta = await V.ataAddress(owner, P.token22, MINT)
const usdcAta = await V.ataAddress(owner, P.token, V.USDC)
const wsolAta = await V.ataAddress(owner, P.token, V.WSOL)
const AMOUNT = 2_000_000
const routeIx = (src, first = P.token22) => ({
  programAddress: P.jup,
  data: cat(
    [0xe5, 0x17, 0xcb, 0x97, 0x7a, 0xe3, 0xad, 0x2a],
    le(1, 4),
    [17, 1],
    [100, 0, 1],
    le(AMOUNT, 8),
    le(123456789, 8),
    le(100, 2),
    [0],
  ),
  accounts: [
    { address: first, role: ACC.R },
    { address: owner, role: ACC.WS },
    { address: src, role: ACC.W },
    { address: outAta, role: ACC.W },
    { address: P.jup, role: ACC.R },
    { address: MINT, role: ACC.R },
    { address: P.jup, role: ACC.R },
    { address: stranger, role: ACC.R },
    { address: P.jup, role: ACC.R },
  ],
})
const createIx = (ata, mint, program) => ({
  programAddress: P.ata,
  data: Uint8Array.from([1]),
  accounts: [
    { address: owner, role: ACC.WS },
    { address: ata, role: ACC.W },
    { address: owner, role: ACC.WS },
    { address: mint, role: ACC.R },
    { address: P.system, role: ACC.R },
    { address: program, role: ACC.R },
  ],
})
const wire = (ixs, tables) => {
  let m = kit.pipe(
    kit.createTransactionMessage({ version: 0 }),
    (x) => kit.setTransactionMessageFeePayer(owner, x),
    (x) => kit.setTransactionMessageLifetimeUsingBlockhash({ blockhash: '4NCYB3kRT8sCNodPNuCZo8VUh4xqpBQxsxed2wd9xaD4', lastValidBlockHeight: 100n }, x),
    (x) => kit.appendTransactionMessageInstructions(ixs, x),
  )
  if (tables) m = kit.compressTransactionMessageUsingAddressLookupTables(m, tables)
  return kit.getBase64EncodedWireTransaction(kit.compileTransaction(m))
}
const tableRpc = (over = {}) => ({
  getMultipleAccounts: () => ({
    send: async () => ({
      value: [
        {
          data: { parsed: { info: { addresses: [usdcAta, outAta], deactivationSlot: '18446744073709551615' }, type: 'lookupTable' }, program: 'address-lookup-table', space: 120n },
          executable: false,
          lamports: 1n,
          owner: 'AddressLookupTab1e1111111111111111111111111',
          space: 120n,
          ...over,
        },
      ],
    }),
  }),
})
const buyBytes = (txBase64, over = {}) =>
  V.verifyBuySwap({ txBase64, owner, outMint: MINT, micros: AMOUNT, outAmount: '123456789', rpc: {}, ...over })
const honest = () => [createIx(outAta, MINT, P.token22), routeIx(usdcAta)]

test('N10: a route whose first account is not a token program is refused', async () => {
  await buyBytes(wire(honest()))
  await assert.rejects(buyBytes(wire([createIx(outAta, MINT, P.token22), routeIx(usdcAta, stranger)])), /not a token program/)
})

test('N7: a lookup table that is active and owned by the lookup table program is accepted', async () => {
  const ok = await buyBytes(wire(honest(), { [stranger]: [usdcAta, outAta] }), { rpc: tableRpc() })
  assert.deepEqual(ok.ataCreates, [outAta])
})

for (const [label, over] of [
  ['owned by another program', { owner: stranger }],
  ['being closed down', { data: { parsed: { info: { addresses: [usdcAta, outAta], deactivationSlot: '123' }, type: 'lookupTable' }, program: 'address-lookup-table', space: 120n } }],
]) {
  test('N7: a lookup table ' + label + ' is refused', async () => {
    await assert.rejects(
      buyBytes(wire(honest(), { [stranger]: [usdcAta, outAta] }), { rpc: tableRpc(over) }),
      /not an active address lookup table/,
    )
  })
}

const wsolBuy = (extra = []) => {
  const ixs = [
    createIx(outAta, MINT, P.token22),
    { programAddress: P.system, data: cat(le(2, 4), le(AMOUNT, 8)), accounts: [{ address: owner, role: ACC.WS }, { address: wsolAta, role: ACC.W }] },
    { programAddress: P.token, data: Uint8Array.from([17]), accounts: [{ address: wsolAta, role: ACC.W }] },
    routeIx(wsolAta),
    ...extra,
  ]
  return buyBytes(wire(ixs), { inMint: V.WSOL })
}
const close = (to) => ({
  programAddress: P.token,
  data: Uint8Array.from([9]),
  accounts: [{ address: wsolAta, role: ACC.W }, { address: to, role: ACC.W }, { address: owner, role: ACC.WS }],
})

test('N4: a wallet that already holds wrapped SOL can buy with SOL: closing its own wrapped SOL account back to itself is allowed, to anyone else is not', async () => {
  const ok = await wsolBuy([close(owner)])
  assert.deepEqual(ok.ataCreates, [outAta])
  await assert.rejects(wsolBuy([close(stranger)]), /closes an account it did not create or pays out to someone else/)
})

test('N4: the wrapped SOL a wallet held before may not fall', () => {
  const data = (amount) => {
    const d = new Uint8Array(165)
    d.set(kit.getAddressEncoder().encode(address(V.WSOL)), 0)
    d.set(kit.getAddressEncoder().encode(address(owner)), 32)
    d.set(le(amount, 8), 64)
    d[108] = 1
    return d
  }
  const acct = (amount, lamports) => ({ lamports: BigInt(lamports), owner: P.token, data: data(amount) })
  const sys = (lamports) => ({ lamports: BigInt(lamports), owner: P.system, data: new Uint8Array() })
  const run = (after) =>
    V.assertGroundTruth({
      owner,
      inMint: V.WSOL,
      outMint: MINT,
      inAmount: BigInt(AMOUNT),
      minOut: 1n,
      keys: [owner, wsolAta, outAta],
      pre: [sys(10_000_000_000), acct(5_000_000_000, 5_002_039_280), null],
      post: [sys(10_000_000_000 - 5090 - AMOUNT - 2_039_280), after, (() => {
        const d = data(123456789)
        d.set(kit.getAddressEncoder().encode(address(MINT)), 0)
        return { lamports: 2_039_280n, owner: P.token22, data: d }
      })()],
      fee: 5090n,
      priorityLamports: 90,
      ataCreates: [outAta],
      rentBySize: new Map([[165, 2_039_280n]]),
    })
  assert.ok(run(acct(5_000_000_000, 5_002_039_280)))
  assert.throws(() => run(acct(4_000_000_000, 4_002_039_280)), /spends wrapped SOL you already held/)
})

// ---------- N3: fees and rent at buy time against what the review screen showed ----------

test('N3: fees and rent that grew past a fifth over the approved basket stop the buy before the wallet is asked', async () => {
  const ctx = await setup()
  const owner = ctx.wallet.account.address
  for (const id of ['nflx', 'aapl', 'tsla']) ctx.world.existing.add(await ataOf(owner, 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb', ctx.world.mintOf(id)))
  const q = await quote(ctx)
  assert.equal(q.legs.reduce((s, l) => s + l.rentLamports, 0), 0)
  ctx.world.existing.clear()
  await assert.rejects(ctx.app.buy.buyBasket(q, ctx.wallet), /higher than the basket you approved/)
  assert.equal(ctx.wallet.calls.sign.length, 0)
})

test('N3: the same fees and rent as approved are bought', async () => {
  const ctx = await setup()
  const res = await ctx.app.buy.buyBasket(await quote(ctx), ctx.wallet)
  await ctx.app.orders.settleOrder(res.order.id)
  assert.deepEqual(legStates(), { nflx: 'confirmed', aapl: 'confirmed', tsla: 'confirmed' })
})
