import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { test } from 'node:test'

import {
  address,
  appendTransactionMessageInstructions,
  AccountRole,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  generateKeyPairSigner,
  getAddressEncoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getTransactionDecoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit'

import * as V from './verify-swap.ts'

const { ataAddress, MAX_PRIORITY_LAMPORTS, routeMintsOf, SwapVerifyError, USDC } = V
const verifyBuySwap = (...a) => V.verifyBuySwap(...a)

const COMPUTE = address('ComputeBudget111111111111111111111111111111')
const ATAP = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const JUP = address('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4')
const TOKEN = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const TOKEN22 = address('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb')
const EVENTS = address('D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf')
const SYSTEM = address('11111111111111111111111111111111')
const WSOL = 'So11111111111111111111111111111111111111112'
const USDT = 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB'
const OUT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh'
const MICROS = 2_000_000
const OUT_AMOUNT = '123456789'
const rpc = {}

const u16 = (n) => Uint8Array.from([n & 255, (n >> 8) & 255])
const u32 = (n) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255])
const u64 = (n) => {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true)
  return b
}
const cat = (...p) => Uint8Array.from(p.flatMap((x) => [...x]))
const WS = AccountRole.WRITABLE_SIGNER
const W = AccountRole.WRITABLE
const R = AccountRole.READONLY
const bytes = (a) => getAddressEncoder().encode(address(a))

const owner = (await generateKeyPairSigner()).address
const other = (await generateKeyPairSigner()).address
const usdcAta = await ataAddress(owner, TOKEN, USDC)
const outAta = await ataAddress(owner, TOKEN22, OUT)

const limitIx = (n = 90_000) => ({ programAddress: COMPUTE, data: cat([2], u32(n)) })
const priceIx = (microLamports = 1000n) => ({ programAddress: COMPUTE, data: cat([3], u64(microLamports)) })
const createIx = (o = {}) => ({
  programAddress: ATAP,
  data: Uint8Array.from([1]),
  accounts: [
    { address: o.payer ?? owner, role: WS },
    { address: o.ata ?? outAta, role: W },
    { address: o.wallet ?? owner, role: o.walletRole ?? WS },
    { address: o.mint ?? OUT, role: R },
    { address: SYSTEM, role: R },
    { address: o.program ?? TOKEN22, role: R },
  ],
})
// The end of a route step: 10,000 basis points, input index 0, output index 1.
const FULL = [0x10, 0x27, 0, 1]
const WHIRLPOOL_STEP = cat([17, 1], FULL)
const plan = (...steps) => cat(u32(steps.length), ...steps)
const routeData = (o = {}) =>
  cat(
    [0xbb, 0x64, 0xfa, 0xcc, 0x31, 0xc4, 0xaf, 0x14],
    u64(o.inAmount ?? MICROS),
    u64(o.out ?? OUT_AMOUNT),
    u16(o.slip ?? 100),
    u16(o.fee ?? 0),
    u16(o.positive ?? 0),
    o.plan ?? plan(WHIRLPOOL_STEP),
    o.trailer ?? [],
  )
const routeIx = (o = {}) => ({
  programAddress: JUP,
  data: o.data ?? routeData(o),
  accounts: [
    { address: o.user ?? owner, role: o.userRole ?? WS },
    { address: o.src ?? usdcAta, role: W },
    { address: o.dst ?? outAta, role: W },
    { address: o.from ?? USDC, role: R },
    { address: o.mint ?? OUT, role: R },
    { address: o.srcProgram ?? TOKEN, role: R },
    { address: o.dstProgram ?? TOKEN22, role: R },
    { address: o.dest7 ?? JUP, role: R },
    { address: o.events ?? EVENTS, role: R },
    { address: o.prog9 ?? JUP, role: R },
    ...(o.extra ?? []),
  ],
})

const BLOCKHASH = '4NCYB3kRT8sCNodPNuCZo8VUh4xqpBQxsxed2wd9xaD4'
const message = (instructions, payer = owner) =>
  pipe(
    createTransactionMessage({ version: 0 }),
    (x) => setTransactionMessageFeePayer(address(payer), x),
    (x) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: BLOCKHASH, lastValidBlockHeight: 100n }, x),
    (x) => appendTransactionMessageInstructions(instructions, x),
  )
const tx = async (instructions, payer = owner) =>
  getBase64EncodedWireTransaction(compileTransaction(message(instructions, payer)))
const good = () => [limitIx(), priceIx(), createIx(), routeIx()]
const verify = async (ixs, over = {}, payer) =>
  verifyBuySwap({
    txBase64: await tx(ixs, payer),
    owner,
    outMint: OUT,
    micros: MICROS,
    outAmount: OUT_AMOUNT,
    rpc,
    ...over,
  })
const refused = async (ixs, why, over, payer) => {
  await assert.rejects(
    () => verify(ixs, over, payer),
    (e) => e instanceof SwapVerifyError && why.test(e.message),
    String(why),
  )
}

test('a swap shaped like the real Jupiter one passes and reports its account creations and priority fee', async () => {
  const r = await verify(good())
  assert.deepEqual(r.ataCreates, [outAta])
  assert.equal(r.priorityLamports, 90)
  assert.equal(r.inAmount, BigInt(MICROS))
  assert.equal(r.minOut, 122_222_221n)
  assert.ok(r.writable.includes(owner) && r.writable.includes(usdcAta) && r.writable.includes(outAta))
  const none = await verify([limitIx(), routeIx()])
  assert.deepEqual(none.ataCreates, [])
  assert.equal(none.priorityLamports, 0)
})

test('a temporary wSOL account created and closed back to the owner passes; closing to anyone else does not', async () => {
  const wsolAta = await ataAddress(owner, TOKEN, WSOL)
  const wsol = createIx({ ata: wsolAta, mint: WSOL, program: TOKEN })
  const close = (dest, auth = owner, account = wsolAta) => ({
    programAddress: TOKEN,
    data: Uint8Array.from([9]),
    accounts: [
      { address: account, role: W },
      { address: dest, role: W },
      { address: auth, role: WS },
    ],
  })
  const r = await verify([limitIx(), wsol, createIx(), routeIx(), close(owner)])
  assert.deepEqual(r.ataCreates, [wsolAta, outAta])
  await refused([limitIx(), wsol, createIx(), routeIx(), close(other)], /closes an account/)
  const held = await verify([limitIx(), createIx(), routeIx(), close(owner)])
  assert.deepEqual(held.ataCreates, [outAta])
  await refused([limitIx(), createIx(), routeIx(), close(other)], /closes an account/)
  await refused([limitIx(), createIx(), routeIx(), close(owner, owner, usdcAta)], /closes an account/)
})

test('must fail: a different USDC amount, quoted amount, slippage, or a platform fee', async () => {
  await refused([limitIx(), createIx(), routeIx({ inAmount: MICROS + 1 })], /different amount/)
  await refused([limitIx(), createIx(), routeIx({ inAmount: 20_000_000 })], /different amount/)
  await refused([limitIx(), createIx(), routeIx({ inAmount: (MICROS * 95) / 100 - 1 })], /different amount/)
  await verify([limitIx(), createIx(), routeIx({ inAmount: (MICROS * 95) / 100 })])
  await refused([limitIx(), createIx(), routeIx({ out: '1' })], /different amount than the quote/)
  await refused([limitIx(), createIx(), routeIx({ slip: 5000 })], /slippage/)
  // 256 has a zero low byte: the fee is two bytes wide in route_v2, and both count.
  for (const fee of [1, 80, 256, 10_000]) await refused([limitIx(), createIx(), routeIx({ fee })], /platform fee/)
  for (const positive of [1, 256, 10_000]) await refused([limitIx(), createIx(), routeIx({ positive })], /part of a better price/)
  await refused(good(), /different amount/, { micros: MICROS - 1 })
  await refused(good(), /different amount than the quote/, { outAmount: '5' })
})

test('must fail: an extra system transfer or any program not on the allow list', async () => {
  const transfer = {
    programAddress: SYSTEM,
    data: cat([2, 0, 0, 0], u64(1_000_000_000)),
    accounts: [
      { address: owner, role: WS },
      { address: other, role: W },
    ],
  }
  await refused([limitIx(), createIx(), routeIx(), transfer], /program it should not call/)
  await refused([limitIx(), transfer, createIx(), routeIx()], /program it should not call/)
})

test('must fail: a signature from someone else, anywhere, or a fee payer that is not the owner', async () => {
  const foreign = {
    programAddress: COMPUTE,
    data: cat([2], u32(1)),
    accounts: [{ address: other, role: AccountRole.READONLY_SIGNER }],
  }
  await refused([limitIx(), createIx(), routeIx(), foreign], /someone other than you/)
  await refused(
    [limitIx(), createIx({ walletRole: R }), routeIx({ user: other, userRole: WS })],
    /someone other than you/,
  )
  await refused(good(), /someone other than you/, {}, other)
})

test('must fail: money routed to or from the wrong token account, or a wrong mint', async () => {
  await refused([limitIx(), createIx(), routeIx({ dst: await ataAddress(other, TOKEN22, OUT) })], /your own account/)
  await refused([limitIx(), createIx(), routeIx({ src: await ataAddress(other, TOKEN, USDC) })], /your own account/)
  await refused([limitIx(), createIx(), routeIx({ dst: await ataAddress(owner, TOKEN22, WSOL) })], /your own account/)
  await refused([limitIx(), createIx(), routeIx({ mint: USDC })], /your own account/)
  await refused([limitIx(), createIx(), routeIx({ user: other, userRole: R })], /does not spend from your wallet/)
  await refused([limitIx(), routeIx()], /your own account/, { outMint: WSOL })
})

test('must fail: a source mint that is not what you pay with, or a token program that does not hold your account', async () => {
  for (const from of [OUT, USDT, WSOL]) await refused([limitIx(), createIx(), routeIx({ from })], /your own account/)
  await refused([limitIx(), createIx(), routeIx({ srcProgram: TOKEN22 })], /does not hold your account/)
  await refused([limitIx(), createIx(), routeIx({ dstProgram: TOKEN })], /does not hold your account/)
  await refused([limitIx(), createIx(), routeIx({ srcProgram: other })], /not a token program/)
  await refused([limitIx(), createIx(), routeIx({ dstProgram: SYSTEM })], /not a token program/)
})

// Every other instruction of the Jupiter program, by its discriminator in the program's IDL: the older route, shared accounts, exact out, ledgers, attestation and the token account helpers.
test('must fail: any instruction of the Jupiter program other than route_v2, with an honest body behind it', async () => {
  const others = ['e517cb977ae3ad2a', 'c1209b3341d69c81', 'd19853937cfed8e9', 'a0752c34dc4d5140', '252ef97ec9a238ca', '9d8ab85215f4f324', '3560e5cad8bbfa18', 'd033ef977b2bed5c', 'b0d169a89a7d453e', '96564774a75d0e68', 'e6798f50779f6aaa', 'e455b9704e4f4d02', '3ec6d6c1d59f6cd2', '74ce1bbfa6130049', '1a4aec976840b7f9', '927c0e00b5717293', '5368c096b4479cc6', 'e8f2c5fdf08f8134', '93f17b64f484ae76', 'cb816785c57d6b56']
  for (const d of others) await refused([limitIx(), createIx(), routeIx({ data: cat(Buffer.from(d, 'hex'), routeData().slice(8)) })], /not a plain Jupiter route/)
})

test('must fail: ATA creation for another wallet, at a wrong address, or for an unexpected mint', async () => {
  await refused([limitIx(), createIx({ wallet: other, walletRole: R }), routeIx()], /someone else/)
  await refused([limitIx(), createIx({ ata: await ataAddress(other, TOKEN22, OUT) }), routeIx()], /wrong address/)
  await refused(
    [limitIx(), createIx({ mint: other, ata: await ataAddress(owner, TOKEN22, other) }), routeIx()],
    /unexpected token/,
  )
  await refused([limitIx(), createIx({ program: SYSTEM }), routeIx()], /unexpected token/)
})

test('a route through an intermediate token passes only when the quote names that token, and at most three', async () => {
  const hop = (await generateKeyPairSigner()).address
  const hopAta = await ataAddress(owner, TOKEN, hop)
  const hopIx = () => createIx({ mint: hop, ata: hopAta, program: TOKEN })
  const ixs = [limitIx(), hopIx(), createIx(), routeIx()]
  const r = await verify(ixs, { routeMints: [USDC, hop, OUT] })
  assert.deepEqual(r.ataCreates, [hopAta, outAta])
  await refused(ixs, /unexpected token/)
  await refused(ixs, /unexpected token/, { routeMints: [USDC, OUT] })
  const many = await Promise.all([1, 2, 3, 4].map(async () => (await generateKeyPairSigner()).address))
  await refused([limitIx(), createIx(), routeIx()], /too many tokens/, { routeMints: many })
  assert.deepEqual(
    routeMintsOf({
      routePlan: [
        { swapInfo: { inputMint: 'a', outputMint: 'b' } },
        { swapInfo: { inputMint: 'b', outputMint: 'c' } },
        {},
      ],
    }),
    ['a', 'b', 'c'],
  )
  assert.deepEqual(routeMintsOf({}), [])
})

test('must fail: no route, two routes, another Jupiter instruction, or a truncated payload', async () => {
  await refused([limitIx(), createIx()], /0 swap instructions/)
  await refused([limitIx(), createIx(), routeIx(), routeIx()], /2 swap instructions/)
  const shared = routeData()
  shared.set([0xc1, 0x20, 0x9b, 0x33, 0x41, 0xd6, 0x9c, 0x81], 0)
  await refused([limitIx(), createIx(), routeIx({ data: shared })], /plain Jupiter route/)
  await refused([limitIx(), createIx(), routeIx({ data: routeData().slice(0, 20) })], /plain Jupiter route|cut short/)
})

test('must fail: priority fee over the limit, a price with no limit, unknown compute budget instruction', async () => {
  assert.equal(MAX_PRIORITY_LAMPORTS, 20_000)
  const over = Math.ceil(((MAX_PRIORITY_LAMPORTS + 1) * 1_000_000) / 100_000)
  await refused([limitIx(100_000), priceIx(BigInt(over)), createIx(), routeIx()], /priority fee/)
  await refused([limitIx(100_000), priceIx(40_000_000n), createIx(), routeIx()], /priority fee is 4000/)
  const edge = Math.floor((MAX_PRIORITY_LAMPORTS * 1_000_000) / 100_000)
  assert.equal(
    (await verify([limitIx(100_000), priceIx(BigInt(edge)), createIx(), routeIx()])).priorityLamports,
    MAX_PRIORITY_LAMPORTS,
  )
  await refused([priceIx(), createIx(), routeIx()], /no compute limit/)
  await refused(
    [{ programAddress: COMPUTE, data: Uint8Array.from([1, 0, 0, 0, 0]) }, createIx(), routeIx()],
    /compute budget instruction/,
  )
})

test('F1 must fail: args hidden at the front of the data with an honest-looking tail', async () => {
  const honestTail = cat(u64(MICROS), u64(OUT_AMOUNT), u16(100), [0])
  await refused(
    [limitIx(), createIx(), routeIx({ inAmount: 50_000_000, trailer: honestTail })],
    /different amount|nobody asked for/,
  )
  await refused([limitIx(), createIx(), routeIx({ trailer: honestTail })], /nobody asked for/)
  await refused([limitIx(), createIx(), routeIx({ trailer: [7] })], /nobody asked for/)
})

test('F1 must fail: a swap type past the last one the program has, an overlong or cut route plan', async () => {
  await refused([limitIx(), createIx(), routeIx({ plan: plan(cat([230], FULL)) })], /not known/)
  await refused([limitIx(), createIx(), routeIx({ plan: plan(cat([255, 0], FULL)) })], /not known/)
  await refused([limitIx(), createIx(), routeIx({ plan: u32(0) })], /0 steps/)
  await refused([limitIx(), createIx(), routeIx({ plan: u32(1000) })], /1000 steps/)
  await refused(
    [limitIx(), createIx(), routeIx({ plan: cat(u32(2), WHIRLPOOL_STEP) })],
    /cut short|nobody asked for|does not parse|not known/,
  )
})

test('route plans with option, vector, and multi-field swap types parse to the byte', async () => {
  const sanctum = cat([43], [1, 2], u32(3), u32(4), FULL)
  const whirlpoolV2 = cat([47, 1], [1], u32(2), [0, 4, 1, 3], FULL)
  const whirlpoolV2None = cat([47, 1], [0], FULL)
  const humidifi = cat([87], u64(7), [1], [0x70, 0x17, 0, 1])
  const dynamicV1 = cat([111], u32(2), [0], u64(9), [1], [1, 1], [0], [0xa0, 0x0f, 0, 1])
  const dynamicV1Some = cat([111], u32(1), [10, 1, 0], [1, 5], FULL)
  const dynamicV2 = cat([146], u32(2), [0], u64(9), [1], u32(300), [1, 1], u32(5), [1, 2], [0xa0, 0x0f, 0, 1])
  const rfq = cat([120, 1], u32(3), [7, 7, 7], FULL)
  const goonFiV4 = cat([204, 1], FULL)
  const scorchV2 = cat([207], u64(5), u64(0), FULL)
  const router = cat([227], new Uint8Array(60), FULL)
  const last = cat([229], FULL)
  for (const steps of [
    [sanctum],
    [whirlpoolV2],
    [whirlpoolV2None],
    [humidifi, WHIRLPOOL_STEP],
    [dynamicV1],
    [dynamicV1Some],
    [dynamicV2],
    [rfq],
    [goonFiV4],
    [scorchV2],
    [router],
  ]) {
    let r
    try {
      r = V.parseRoute(routeData({ plan: plan(...steps) }))
    } catch (e) {
      throw new Error('swap type tag ' + steps[0][0] + ': ' + e.message)
    }
    assert.equal(r.inAmount, BigInt(MICROS))
    assert.equal(r.slippageBps, 100)
  }
  assert.throws(() => V.parseRoute(routeData({ plan: plan(last) })), /does not parse|cut short|nobody asked/)
  assert.throws(() => V.parseRoute(routeData({ plan: plan(cat([47, 1], [2], FULL)) })), SwapVerifyError)
  assert.throws(
    () => V.parseRoute(routeData({ plan: plan(cat([111], u32(1), [200], [0], FULL)) })),
    SwapVerifyError,
  )
  assert.throws(() => V.parseRoute(routeData({ plan: plan(cat([120, 1], u32(5000), FULL)) })), SwapVerifyError)
})

test('F2 must fail: the route sends the stock to a destination account other than the one it shows', async () => {
  const thirdParty = await ataAddress(other, TOKEN22, OUT)
  await refused([limitIx(), createIx(), routeIx({ dest7: thirdParty })], /different account than the one it shows/)
  await refused([limitIx(), createIx(), routeIx({ dest7: usdcAta })], /different account than the one it shows/)
  await refused([limitIx(), createIx(), routeIx({ prog9: other })], /not run by the Jupiter program/)
  await refused([limitIx(), createIx(), routeIx({ events: other })], /not run by the Jupiter program/)
  await refused([limitIx(), createIx(), routeIx({ data: routeData().slice(0, 7) })], /plain Jupiter route/)
  await refused([limitIx(), createIx(), { ...routeIx(), accounts: routeIx().accounts.slice(0, 9) }], /too few accounts/)
  const same = await verify([limitIx(), createIx(), routeIx({ dest7: outAta })])
  assert.deepEqual(same.ataCreates, [outAta])
})

const tableRpc = (addresses, { owner: programOwner = 'AddressLookupTab1e1111111111111111111111111', deactivationSlot = '18446744073709551615' } = {}) => ({
  getMultipleAccounts: () => ({
    send: async () => ({
      value: [
        addresses && {
          data: { parsed: { info: { addresses, deactivationSlot }, type: 'lookupTable' }, program: 'address-lookup-table', space: 120n },
          executable: false,
          lamports: 1n,
          owner: programOwner,
          space: 120n,
        },
      ],
    }),
  }),
})
const viaTable = async (rpc, ix = routeIx()) => {
  const compressed = pipe(message([limitIx(), createIx(), ix]), (m) =>
    compressTransactionMessageUsingAddressLookupTables(m, { [other]: [usdcAta, outAta] }),
  )
  const txBase64 = getBase64EncodedWireTransaction(compileTransaction(compressed))
  const decoded = getCompiledTransactionMessageDecoder().decode(
    getTransactionDecoder().decode(getBase64Encoder().encode(txBase64)).messageBytes,
  )
  assert.equal(decoded.addressTableLookups?.length, 1)
  return verifyBuySwap({ txBase64, owner, outMint: OUT, micros: MICROS, outAmount: OUT_AMOUNT, rpc })
}

test('F7: main route accounts held in an address lookup table are checked on the resolved addresses', async () => {
  const ok = await viaTable(tableRpc([usdcAta, outAta]))
  assert.deepEqual(ok.ataCreates, [outAta])
})

test('F7 must fail: a lookup table that resolves the route accounts to someone else, or cannot be read', async () => {
  const thirdParty = await ataAddress(other, TOKEN22, OUT)
  await assert.rejects(
    () => viaTable(tableRpc([usdcAta, thirdParty])),
    (e) => e instanceof SwapVerifyError && /wrong address|into your own account/.test(e.message),
  )
  await assert.rejects(
    () => viaTable(tableRpc(null)),
    (e) => e instanceof SwapVerifyError && /lookup table/.test(e.message),
  )
  await assert.rejects(
    () => viaTable(tableRpc([usdcAta, outAta], { owner: other })),
    (e) => e instanceof SwapVerifyError && /not an active address lookup table/.test(e.message),
  )
  await assert.rejects(
    () => viaTable(tableRpc([usdcAta, outAta], { deactivationSlot: '123' })),
    (e) => e instanceof SwapVerifyError && /not an active address lookup table/.test(e.message),
  )
  const down = { getMultipleAccounts: () => ({ send: async () => Promise.reject(new Error('HTTP 429')) }) }
  await assert.rejects(
    () => viaTable(down),
    (e) => e instanceof SwapVerifyError && /lookup table/.test(e.message),
  )
})

test('selling: stock in, USDC out, a bigint amount and a Token-2022 input account', async () => {
  const stockAta = await ataAddress(owner, TOKEN22, OUT)
  const usdcOut = await ataAddress(owner, TOKEN, USDC)
  const sell = (o = {}) =>
    verifyBuySwap({
      txBase64: o.txBase64,
      owner,
      inMint: OUT,
      outMint: USDC,
      micros: o.micros ?? 12_345_678_901n,
      outAmount: '2500000',
      rpc,
    })
  const ixs = (o = {}) => [
    limitIx(),
    createIx({ ata: usdcOut, mint: USDC, program: TOKEN }),
    routeIx({ src: o.src ?? stockAta, dst: usdcOut, from: o.from ?? OUT, mint: USDC, srcProgram: TOKEN22, dstProgram: TOKEN, inAmount: 12_345_678_901n, out: '2500000' }),
  ]
  const honest = await tx(ixs())
  const wrongSource = await tx(ixs({ src: usdcAta }))
  const r = await sell({ txBase64: honest })
  assert.equal(r.inAmount, 12_345_678_901n)
  await assert.rejects(() => sell({ txBase64: honest, micros: 12_345_678_902n }), /different amount/)
  await assert.rejects(() => sell({ txBase64: wrongSource }), /your own account/)
  const wsolAta = await ataAddress(owner, TOKEN, WSOL)
  const closeWsol = (to) => ({
    programAddress: TOKEN,
    data: Uint8Array.from([9]),
    accounts: [
      { address: wsolAta, role: W },
      { address: to, role: W },
      { address: owner, role: WS },
    ],
  })
  const viaSol = await sell({ txBase64: await tx([...ixs(), closeWsol(owner)]) })
  assert.equal(viaSol.inAmount, 12_345_678_901n)
  const bad = await tx([...ixs(), closeWsol(other)])
  await assert.rejects(() => sell({ txBase64: bad }), /closes an account/)
})

test('paying in SOL: exactly the input goes to your own wrapped SOL account, once, then sync, route, close', async () => {
  const wsolAta = await ataAddress(owner, TOKEN, WSOL)
  const lamports = 25_000_000n
  const wrap = (amount = lamports, to = wsolAta) => ({
    programAddress: SYSTEM,
    data: cat([2, 0, 0, 0], u64(amount)),
    accounts: [
      { address: owner, role: WS },
      { address: to, role: W },
    ],
  })
  const sync = { programAddress: TOKEN, data: Uint8Array.from([17]), accounts: [{ address: wsolAta, role: W }] }
  const close = {
    programAddress: TOKEN,
    data: Uint8Array.from([9]),
    accounts: [
      { address: wsolAta, role: W },
      { address: owner, role: W },
      { address: owner, role: WS },
    ],
  }
  const mk = (o = {}) => [
    limitIx(),
    createIx({ ata: wsolAta, mint: WSOL, program: TOKEN }),
    ...(o.wraps ?? [wrap()]),
    ...(o.noSync ? [] : [sync]),
    createIx(),
    routeIx({ src: wsolAta, from: WSOL, inAmount: lamports }),
    close,
  ]
  const run = async (ixs) =>
    verifyBuySwap({
      txBase64: await tx(ixs),
      owner,
      inMint: WSOL,
      outMint: OUT,
      micros: lamports,
      outAmount: OUT_AMOUNT,
      rpc,
    })
  const r = await run(mk())
  assert.equal(r.inAmount, lamports)
  await assert.rejects(() => run(mk({ wraps: [wrap(lamports + 1n)] })), /different amount/)
  await assert.rejects(() => run(mk({ wraps: [wrap(lamports, other)] })), /somewhere other than your own/)
  await assert.rejects(() => run(mk({ wraps: [wrap(), wrap()] })), /somewhere other than your own/)
  await assert.rejects(() => run(mk({ wraps: [] })), /does not wrap exactly/)
  await assert.rejects(() => run(mk({ noSync: true })), /does not wrap exactly/)
  await refused([limitIx(), wrap(), createIx(), routeIx()], /program it should not call/)
})

const tokenData = (mint, who, amount, o = {}) => {
  const d = new Uint8Array(o.len ?? 165)
  d.set(bytes(mint), 0)
  d.set(bytes(who), 32)
  d.set(u64(amount), 64)
  if (o.delegate) d.set(cat([1, 0, 0, 0], bytes(o.delegate)), 72)
  d[108] = 1
  if (o.closeAuth) d.set(cat([1, 0, 0, 0], bytes(o.closeAuth)), 129)
  return d
}
const snap = (data, program = TOKEN, lamports = 2_039_280n) => ({ lamports, owner: program, data })
const sys = (lamports) => ({ lamports, owner: SYSTEM, data: new Uint8Array() })
const RENT = 2_039_280n
const FEE = 5000n
const MIN_OUT = 122_222_221n

const world = (o = {}) => {
  const keys = [owner, usdcAta, outAta, ...(o.keys ?? [])]
  const pre = [
    sys(10_000_000_000n),
    snap(tokenData(USDC, owner, 100_000_000n, { delegate: o.preDelegate })),
    null,
    ...(o.pre ?? []),
  ]
  const post = [
    sys(o.solAfter ?? 10_000_000_000n - FEE - 90n - RENT),
    snap(tokenData(USDC, owner, 100_000_000n - BigInt(o.spend ?? MICROS), { delegate: o.postDelegate })),
    o.noOut ? null : snap(tokenData(OUT, o.outOwner ?? owner, o.got ?? 123_456_789n, o.outExtra), TOKEN22),
    ...(o.post ?? []),
  ]
  return {
    owner,
    inMint: USDC,
    outMint: OUT,
    inAmount: BigInt(MICROS),
    minOut: o.minOut ?? MIN_OUT,
    keys,
    pre: o.preAll ?? pre,
    post: o.postAll ?? post,
    fee: 'fee' in o ? o.fee : FEE + 90n,
    priorityLamports: 90,
    ataCreates: o.creates ?? [outAta],
    rentBySize: 'rent' in o ? o.rent : new Map([[165, RENT]]),
  }
}
const gt = (o) => V.assertGroundTruth(world(o))
const gtRefused = (o, why) =>
  assert.throws(
    () => gt(o),
    (e) => e instanceof SwapVerifyError && why.test(e.message),
    String(why),
  )

test('ground truth: the exact spend, the minimum out, only fees and rent of SOL, passes', () => {
  assert.equal(gt().received, 123_456_789n)
  assert.equal(gt({ got: MIN_OUT }).received, MIN_OUT)
})

test('F5 must fail: more USDC leaves than shown, or less stock arrives than the minimum', () => {
  gtRefused({ spend: MICROS + 1 }, /exactly the amount shown/)
  gtRefused({ spend: 100_000_000 }, /exactly the amount shown/)
  gtRefused({ spend: 0 }, /exactly the amount shown/)
  gtRefused({ spend: (MICROS * 95) / 100 - 1 }, /exactly the amount shown/)
  assert.equal(gt({ spend: (MICROS * 95) / 100 }).received, 123_456_789n, '95% exactly is accepted')
  gtRefused({ got: MIN_OUT - 1n }, /less than the minimum/)
  gtRefused({ noOut: true }, /less than the minimum/)
})

test("F2 must fail: the stock lands in someone else's token account, not the owner's", () => {
  gtRefused({ outOwner: other }, /less than the minimum/)
})

test('F3 must fail: another token of the owner goes down (USDT, a stock, wrapped SOL), or a token account is closed', async () => {
  const usdtAta = await ataAddress(owner, TOKEN, USDT)
  const wsolAta = await ataAddress(owner, TOKEN, WSOL)
  const stock2 = await ataAddress(owner, TOKEN22, 'XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W')
  gtRefused(
    { keys: [usdtAta], pre: [snap(tokenData(USDT, owner, 50_000_000n))], post: [snap(tokenData(USDT, owner, 0n))] },
    /another token/,
  )
  gtRefused(
    {
      keys: [stock2],
      pre: [snap(tokenData('XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W', owner, 9n), TOKEN22)],
      post: [snap(tokenData('XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W', owner, 8n), TOKEN22)],
    },
    /another token/,
  )
  gtRefused(
    { keys: [usdtAta], pre: [snap(tokenData(USDT, owner, 50_000_000n))], post: [null] },
    /closes one of your token accounts/,
  )
  gtRefused(
    { keys: [wsolAta], pre: [snap(tokenData(WSOL, owner, 900_000_000n), TOKEN, 902_039_280n)], post: [null] },
    /more SOL than the fees/,
  )
})

test('ground truth: the SOL leaving is bounded by fee, priority fee and rent, and nothing more', () => {
  const limit = 10_000_000_000n - FEE - 90n - RENT
  assert.equal(gt({ solAfter: limit }).received, 123_456_789n)
  gtRefused({ solAfter: limit - 1n }, /more SOL than the fees/)
  gtRefused({ solAfter: 1_000_000_000n }, /more SOL than the fees/)
  gtRefused({ creates: [], noOut: false }, /opens a token account of yours/)
})

test('ground truth: the wrapped SOL account the wallet already held is closed and every lamport reaches the wallet', async () => {
  const wsolAta = await ataAddress(owner, TOKEN, WSOL)
  const held = [snap(tokenData(WSOL, owner, 900_000_000n), TOKEN, 902_039_280n)]
  const back = 10_000_000_000n - FEE - 90n - RENT + 902_039_280n
  assert.equal(gt({ keys: [wsolAta], pre: held, post: [null], solAfter: back }).unwrapped, 900_000_000n)
  gtRefused({ keys: [wsolAta], pre: held, post: [null], solAfter: back - 1n }, /more SOL than the fees/)
})

test('must fail: a delegate or close authority appears, or control of an account changes', async () => {
  gtRefused({ postDelegate: other }, /who controls/)
  gtRefused({ outExtra: { delegate: other } }, /someone else control/)
  gtRefused({ outExtra: { closeAuth: other } }, /someone else control/)
  const stolen = { ...snap(tokenData(USDC, other, 98_000_000n)) }
  const post = world().post.slice()
  post[1] = stolen
  gtRefused({ postAll: post }, /closes one of your token accounts/)
  const ok = gt({ preDelegate: other, postDelegate: other })
  assert.equal(ok.received, 123_456_789n)
})

test('must fail: any value missing or unreadable', () => {
  const w = world()
  gtRefused({ fee: null }, /fee could not be read/)
  gtRefused({ postAll: w.post.slice(0, 2) }, /did not return every account/)
  gtRefused({ postAll: [w.post[0], w.post[1], undefined] }, /could not be read/)
  gtRefused({ preAll: [undefined, w.pre[1], null] }, /could not be read/)
  gtRefused({ preAll: [null, w.pre[1], null] }, /balance could not be read/)
})

const b64 = (d) => Buffer.from(d).toString('base64')
const wire = (s) =>
  s === null ? null : { data: [b64(s.data), 'base64'], lamports: s.lamports, owner: s.owner, executable: false }
const fakeChain = (w, o = {}) => {
  const calls = []
  const rpc = {
    getMultipleAccounts: (addrs, cfg) => ({
      send: async () => {
        calls.push(['getMultipleAccounts', addrs, cfg])
        return { context: { slot: 77n }, value: w.pre.map(wire) }
      },
    }),
    simulateTransaction: (_, cfg) => ({
      send: async () => {
        calls.push(['simulateTransaction', cfg])
        return { context: { slot: 78n }, value: { err: o.err ?? null, accounts: o.accounts ?? w.post.map(wire) } }
      },
    }),
    getFeeForMessage: () => ({ send: async () => ({ value: 'fee' in o ? o.fee : 5090n }) }),
    getMinimumBalanceForRentExemption: (size) => ({
      send: async () => {
        calls.push(['getMinimumBalanceForRentExemption', size])
        if ('rent' in o) return o.rent === null ? Promise.reject(new Error('HTTP 500')) : o.rent
        return RENT
      },
    }),
  }
  return { rpc, calls }
}

test('checkGroundTruth reads before and after through the chain, with timeouts, and refuses on any gap', async () => {
  const x = { txBase64: await tx(good()), owner, outMint: OUT, micros: MICROS, outAmount: OUT_AMOUNT }
  const v = await verifyBuySwap({ ...x, rpc })
  const w = world({ keys: [], pre: [], post: [] })
  const chainFor = (o) =>
    fakeChain(
      {
        ...w,
        keys: v.writable,
        pre: v.writable.map((k) => w.pre[w.keys.indexOf(k)] ?? null),
        post: v.writable.map((k) => w.post[w.keys.indexOf(k)] ?? null),
      },
      o,
    )
  const fake = chainFor()
  const r = await V.checkGroundTruth({ ...x, rpc: fake.rpc }, v)
  assert.equal(r.received, 123_456_789n)
  assert.equal(r.fee, 5000n + BigInt(v.priorityLamports))
  assert.equal(r.rent, RENT, 'the rent is the node figure for the real account size')
  assert.equal(r.newAccounts, 1)
  assert.deepEqual(fake.calls.filter((c) => c[0] === 'getMinimumBalanceForRentExemption').map((c) => c[1]), [165n, 165n], 'the floor for the accounts about to open, then the rent of the opened account')
  await assert.rejects(
    () => V.checkGroundTruth({ ...x, rpc: chainFor({ rent: null }).rpc }, v),
    /rent for a new account could not be read/,
  )
  await assert.rejects(
    () => V.checkGroundTruth({ ...x, rpc: chainFor({ fee: 5091n }).rpc }, v),
    /not the fee its instructions ask for/,
  )
  const sim = fake.calls.find((c) => c[0] === 'simulateTransaction')
  assert.equal(sim[1].minContextSlot, 77n)
  assert.deepEqual(sim[1].accounts.addresses, v.writable)
  const short = fakeChain(w, { accounts: [] })
  await assert.rejects(
    () => V.checkGroundTruth({ ...x, rpc: short.rpc }, v),
    /not return every account|could not be read/,
  )
  const failing = fakeChain(w, { err: { InstructionError: [3, { Custom: 6001n }] } })
  await assert.rejects(
    () => V.checkGroundTruth({ ...x, rpc: failing.rpc }, v),
    (e) => e instanceof V.SimulationFailed && /would fail on chain right now/.test(e.message) && /Custom/.test(e.detail),
  )
})

test('withBlockhash changes only the blockhash, and the static check passes on the result', async () => {
  const original = await tx(good())
  const fresh = '8dKdF5WSgGCJtqvqRFEMFdgGvEMF5nZ7n1sd2h3uPv4W'
  const next = V.withBlockhash(original, fresh)
  assert.notEqual(next, original)
  const a = getCompiledTransactionMessageDecoder().decode(
    getTransactionDecoder().decode(getBase64Encoder().encode(original)).messageBytes,
  )
  const b = getCompiledTransactionMessageDecoder().decode(
    getTransactionDecoder().decode(getBase64Encoder().encode(next)).messageBytes,
  )
  assert.equal(b.lifetimeToken, fresh)
  assert.deepEqual({ ...b, lifetimeToken: a.lifetimeToken }, a)
  const r = await verifyBuySwap({ txBase64: next, owner, outMint: OUT, micros: MICROS, outAmount: OUT_AMOUNT, rpc })
  assert.deepEqual(r.ataCreates, [outAta])
})

test('F6 must fail: no reference price, or a quote more than 5% away from it either way', () => {
  const refusal = /nothing was sent/
  assert.throws(
    () => V.assertNearReference(100, null),
    (e) => e instanceof SwapVerifyError && refusal.test(e.message),
  )
  assert.throws(() => V.assertNearReference(100, undefined), refusal)
  assert.throws(() => V.assertNearReference(100, 0), refusal)
  assert.throws(() => V.assertNearReference(Number.NaN, 100), refusal)
  assert.throws(() => V.assertNearReference(105.01, 100), /5\.0% above the reference/)
  assert.throws(() => V.assertNearReference(130, 100), /30\.0% above/)
  assert.throws(() => V.assertNearReference(94.99, 100), /5\.0% below the reference/)
  assert.throws(() => V.assertNearReference(80, 100), /20\.0% below/)
  V.assertNearReference(105, 100)
  V.assertNearReference(95, 100)
})

test('ataAddress matches the account Jupiter really created for this mint', async () => {
  assert.equal(
    await ataAddress('F3ZhcZWzd9ApzJCqir3eF64HALrisPsUeWTJpkbgtuap', TOKEN22, OUT),
    '7BYssnTtogE9LEsCQAzyNvwrMbbzwuebBkn9bjCmaUyD',
  )
  assert.equal(
    await ataAddress('F3ZhcZWzd9ApzJCqir3eF64HALrisPsUeWTJpkbgtuap', TOKEN, WSOL),
    'J421qre5pa4HsFLZyuULFKgtEAMxv994SSu5HfeFnkrH',
  )
})
