import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  address,
  appendTransactionMessageInstructions,
  AccountRole,
  compileTransaction,
  createTransactionMessage,
  generateKeyPairSigner,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from '@solana/kit'

import { ataAddress, MAX_PRIORITY_LAMPORTS, SwapVerifyError, USDC, verifyBuySwap } from './verify-swap.ts'

const COMPUTE = address('ComputeBudget111111111111111111111111111111')
const ATAP = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const JUP = address('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4')
const TOKEN = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const TOKEN22 = address('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb')
const SYSTEM = address('11111111111111111111111111111111')
const WSOL = 'So11111111111111111111111111111111111111112'
const OUT = 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh'
const MICROS = 2_000_000
const OUT_AMOUNT = '123456789'
const rpc = {}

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
const routeData = (o = {}) =>
  cat(
    [0xe5, 0x17, 0xcb, 0x97, 0x7a, 0xe3, 0xad, 0x2a],
    u32(0),
    u64(o.inAmount ?? MICROS),
    u64(o.out ?? OUT_AMOUNT),
    Uint8Array.from([(o.slip ?? 100) & 255, (o.slip ?? 100) >> 8]),
    Uint8Array.from([o.fee ?? 0]),
  )
const routeIx = (o = {}) => ({
  programAddress: JUP,
  data: o.data ?? routeData(o),
  accounts: [
    { address: TOKEN22, role: R },
    { address: o.user ?? owner, role: o.userRole ?? WS },
    { address: o.src ?? usdcAta, role: W },
    { address: o.dst ?? outAta, role: W },
    { address: JUP, role: R },
    { address: o.mint ?? OUT, role: R },
    { address: other, role: W },
  ],
})

async function tx(instructions, payer = owner) {
  const m = pipe(
    createTransactionMessage({ version: 0 }),
    (x) => setTransactionMessageFeePayer(address(payer), x),
    (x) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: '4NCYB3kRT8sCNodPNuCZo8VUh4xqpBQxsxed2wd9xaD4', lastValidBlockHeight: 100n },
        x,
      ),
    (x) => appendTransactionMessageInstructions(instructions, x),
  )
  return getBase64EncodedWireTransaction(compileTransaction(m))
}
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
  const none = await verify([limitIx(), routeIx()])
  assert.deepEqual(none, { ataCreates: [], priorityLamports: 0 })
})

test('a temporary wSOL account created and closed back to the owner passes; closing to anyone else does not', async () => {
  const wsolAta = await ataAddress(owner, TOKEN, WSOL)
  const wsol = createIx({ ata: wsolAta, mint: WSOL, program: TOKEN })
  const close = (dest, auth = owner) => ({
    programAddress: TOKEN,
    data: Uint8Array.from([9]),
    accounts: [
      { address: wsolAta, role: W },
      { address: dest, role: W },
      { address: auth, role: WS },
    ],
  })
  const r = await verify([limitIx(), wsol, createIx(), routeIx(), close(owner)])
  assert.deepEqual(r.ataCreates, [wsolAta, outAta])
  await refused([limitIx(), wsol, createIx(), routeIx(), close(other)], /closes an account/)
  await refused([limitIx(), createIx(), routeIx(), close(owner)], /closes an account/)
})

test('must fail: a different USDC amount, quoted amount, slippage, or a platform fee', async () => {
  await refused([limitIx(), createIx(), routeIx({ inAmount: MICROS + 1 })], /different amount/)
  await refused([limitIx(), createIx(), routeIx({ inAmount: 20_000_000 })], /different amount/)
  await refused([limitIx(), createIx(), routeIx({ out: '1' })], /different amount than the quote/)
  await refused([limitIx(), createIx(), routeIx({ slip: 5000 })], /slippage/)
  await refused([limitIx(), createIx(), routeIx({ fee: 80 })], /platform fee/)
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

test('must fail: ATA creation for another wallet, at a wrong address, or for an unexpected mint', async () => {
  await refused([limitIx(), createIx({ wallet: other, walletRole: R }), routeIx()], /someone else/)
  await refused([limitIx(), createIx({ ata: await ataAddress(other, TOKEN22, OUT) }), routeIx()], /wrong address/)
  await refused(
    [limitIx(), createIx({ mint: other, ata: await ataAddress(owner, TOKEN22, other) }), routeIx()],
    /unexpected token/,
  )
  await refused([limitIx(), createIx({ program: SYSTEM }), routeIx()], /unexpected token/)
})

test('must fail: no route, two routes, another Jupiter instruction, or a truncated payload', async () => {
  await refused([limitIx(), createIx()], /0 swap instructions/)
  await refused([limitIx(), createIx(), routeIx(), routeIx()], /2 swap instructions/)
  const shared = routeData()
  shared.set([0xc1, 0x20, 0x9b, 0x33, 0x41, 0xd6, 0x9c, 0x81], 0)
  await refused([limitIx(), createIx(), routeIx({ data: shared })], /plain Jupiter route/)
  await refused([limitIx(), createIx(), routeIx({ data: routeData().slice(0, 20) })], /plain Jupiter route/)
})

test('must fail: priority fee over the limit, a price with no limit, unknown compute budget instruction', async () => {
  const over = Math.ceil(((MAX_PRIORITY_LAMPORTS + 1) * 1_000_000) / 100_000)
  await refused([limitIx(100_000), priceIx(BigInt(over)), createIx(), routeIx()], /priority fee/)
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
