// Test harness for the basket money path. Everything here is a test double: a module loader that maps the app's
// aliases and swaps react-native-mmkv for an in-memory disk, a virtual clock, a fake network (Jupiter, the Stockpile API and
// Solana JSON-RPC all go through the real code paths over a fetch double), and a wallet that signs with a real key.
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import {
  AccountRole,
  address,
  generateKeyPairSigner,
  getBase58Decoder,
  getAddressEncoder,
  getBase58Encoder,
  getBase64Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getPublicKeyFromAddress,
  getSignatureFromTransaction,
  getTransactionDecoder,
  signTransaction,
  verifySignature,
} from '@solana/kit'

import './mutation-hook.mjs'
import { disk } from './mmkv-double.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
export const SRC = path.resolve(here, '../../..')
const srcHref = pathToFileURL(SRC + path.sep).href
const mmkvUrl = new URL('./mmkv-double.mjs', import.meta.url).href
const mintsUrl = new URL('./issuer-mints-double.mjs', import.meta.url).href
const harnessUrl = import.meta.url

const EXT = ['', '.ts', '.tsx', '/index.ts', '/index.tsx']
const fileFor = (abs) =>
  EXT.map((e) => abs + e).find((p) => fs.existsSync(p) && fs.statSync(p).isFile())
// Files that keep nothing between calls are loaded once. Node never frees a module, so loading all of them again for every simulated restart took a kill sweep past a gigabyte,
// and on a small or busy machine the file died with no failed test in it.
const STATELESS = /\/(verify-swap|sell-math|sell-gate|shares|version|sentences|friendly-error|known-mint|mainnet-rpc|basket|words|countries)\.(ts|js)$/
const genOf = (u) => (u ? /[?&]gen=(\d+)/.exec(u)?.[1] : undefined)

registerHooks({
  resolve(spec, ctx, next) {
    if (spec === 'react-native-mmkv') return { url: mmkvUrl, shortCircuit: true }
    if (spec === './issuer-mints') return { url: mintsUrl, shortCircuit: true }
    const parent = ctx.parentURL
    const inSrc = !!parent && parent.startsWith(srcHref)
    let abs = null
    if (inSrc && spec.startsWith('@/')) abs = path.join(SRC, spec.slice(2))
    else if (inSrc && spec.startsWith('.')) abs = path.resolve(path.dirname(fileURLToPath(parent)), spec)
    if (abs) {
      const file = fileFor(abs)
      if (!file) throw new Error('harness cannot resolve ' + spec + ' from ' + parent)
      const gen = STATELESS.test(file) ? undefined : genOf(parent)
      return { url: pathToFileURL(file).href + (gen ? '?gen=' + gen : ''), shortCircuit: true }
    }
    // A test that loads such a file by address gets the same copy.
    if (spec.startsWith(srcHref) && STATELESS.test(spec.split('?')[0])) return { shortCircuit: true, url: spec.split('?')[0] }
    if (inSrc && !/^(\.|file:|node:)/.test(spec)) return next(spec, { ...ctx, parentURL: harnessUrl })
    return next(spec, ctx)
  },
})

// ---------- process model: virtual clock, timers, and kill ----------

export const proc = { epoch: 0, dead: false }
export const clock = { now: new Date(2026, 11, 28, 12, 0, 0).getTime() }
export const FRIDAY_WEEK = '2026-12-25'
Date.now = () => clock.now
// The real AbortSignal.timeout would wake a killed app ten seconds later.
AbortSignal.timeout = () => new AbortController().signal
const defer = globalThis.setImmediate
// Signing and verifying run on real threads for real time. A virtual timer must not fire, and move the clock, while one is running.
let busy = 0
for (const name of ['sign', 'verify', 'importKey', 'exportKey', 'generateKey', 'digest']) {
  const real = crypto.subtle[name].bind(crypto.subtle)
  crypto.subtle[name] = async (...args) => {
    busy++
    try {
      return await real(...args)
    } finally {
      busy--
    }
  }
}
// A timer sleeps in virtual time: it fires at once and moves the clock. A timer set before a kill never fires.
globalThis.setTimeout = (fn, ms = 0, ...args) => {
  if (proc.dead) return 0
  const e = proc.epoch
  const fire = () => {
    if (e !== proc.epoch) return
    if (busy > 0) return void defer(fire)
    clock.now += ms
    fn(...args)
  }
  defer(fire)
  return 0
}
const dead = () => new Promise(() => {})

// The app process dies: nothing it had in flight ever resolves again. Disk survives.
export const kill = () => {
  proc.epoch++
  proc.dead = true
}
export const tick = (n = 1) => new Promise((r) => defer(r, n))
// Waits (in real event-loop turns) until the app has reached a step.
export async function until(pred, what = 'condition') {
  for (let i = 0; i < 2000; i++) {
    if (pred()) return
    await tick()
    if (busy > 0) i--
  }
  throw new Error('never reached: ' + what)
}

// ---------- chain, Jupiter and API world ----------

const COMPUTE = address('ComputeBudget111111111111111111111111111111')
const ATAP = address('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL')
const JUP = address('JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4')
const TOKEN = address('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA')
const TOKEN22 = address('TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb')
const SYSTEM = address('11111111111111111111111111111111')
export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const WSOL = 'So11111111111111111111111111111111111111112'
const WS = AccountRole.WRITABLE_SIGNER
const W = AccountRole.WRITABLE
const RO = AccountRole.READONLY

const u32 = (n) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255])
const u64 = (n) => {
  const b = new Uint8Array(8)
  new DataView(b.buffer).setBigUint64(0, BigInt(n), true)
  return b
}
const cat = (...p) => Uint8Array.from(p.flatMap((x) => [...x]))
const addr = (n) => getBase58Decoder().decode(Uint8Array.from({ length: 32 }, (_, i) => (i === 0 ? n : i * 7 + n)))

export const RENT = 2_039_280
const ROUTE_V2 = [0xbb, 0x64, 0xfa, 0xcc, 0x31, 0xc4, 0xaf, 0x14]
const EVENTS = address('D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf')
const FEE_LAMPORTS = 5000n
const PRIORITY_LAMPORTS = 90n
const addrBytes = (a) => Uint8Array.from(getAddressEncoder().encode(address(a)))

// An SPL token account as the token program lays it out: mint, owner, amount, delegate option, state, close authority option.
const tokenData = ({ mint, owner, amount, delegate, closeAuthority }) => {
  const d = new Uint8Array(165)
  d.set(addrBytes(mint), 0)
  d.set(addrBytes(owner), 32)
  d.set(u64(amount), 64)
  if (delegate) {
    d[72] = 1
    d.set(addrBytes(delegate), 76)
  }
  d[108] = 1
  if (closeAuthority) {
    d[129] = 1
    d.set(addrBytes(closeAuthority), 133)
  }
  return d
}
const account = (lamports, owner, data = new Uint8Array()) => ({
  data: [getBase64Decoder().decode(data), 'base64'],
  executable: false,
  lamports: Number(lamports),
  owner: String(owner),
  rentEpoch: 0,
  space: data.length,
})
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

export async function ataOf(owner, program, mint) {
  const { ataAddress } = await import(pathToFileURL(path.join(SRC, 'features/basket/util/verify-swap.ts')).href)
  return ataAddress(owner, program, mint)
}

// The default catalog: five companies and the S&P 500 token, each with its own mint.
const ASSETS = ['nflx', 'aapl', 'tsla', 'msft', 'nvda', 'sp500']
export const MINT = (id) => addr(10 + ASSETS.indexOf(id))

export function makeWorld() {
  const w = {
    height: 1_000,
    usdc: 1_000_000_000,
    lamports: 5_000_000_000,
    solUsdMicros: 200_000_000,
    calls: [],
    sent: [],
    landed: new Map(),
    swaps: new Map(),
    swapCount: 0,
    swapByMint: new Map(),
    swapByRoute: new Map(),
    fresh: new Map(),
    freshCount: 0,
    traps: [],
    owner: null,
    shelf: {},
    mints: {},
    existing: new Set(),
    accts: new Map(),
    // What the owner holds of each stock mint, in raw units, for the sell side. A mint with no entry has no token account.
    hold: {},
    feeUnreadable: false,
    capture: { simulate: [], quote: [] },
  }
  ASSETS.forEach((id, i) => {
    const mint = addr(10 + i)
    w.shelf[id] = {
      id,
      name: id.toUpperCase() + ' Inc',
      symbol: id.toUpperCase() + 'x',
      issuer: 'xStocks',
      mint,
      decimals: 8,
      multiplier: 1,
      buyable: true,
      reason: null,
      roundTripPct: 0.5,
      priceImpactPct: 0.2,
    }
    w.mints[mint] = { hop: id === 'tsla', id, rate: 1, impact: '0.002', fate: 'confirm', simErr: null, tamper: null }
  })
  w.mintOf = (id) => w.shelf[id].mint
  w.cfg = (id) => w.mints[w.shelf[id].mint]
  w.assetOfMint = (mint) => w.mints[mint]?.id
  // Kill the app on the first call that matches. when 'before': the call never runs. when 'after': it runs, its effect is real, and the app never sees the answer.
  w.killOn = (match, when = 'before') => {
    const trap = { match, when, hit: 0 }
    w.traps.push(trap)
    return trap
  }
  w.assetOfTx = (txBase64) => swapOf(w, txBase64)?.id
  w.sentAssets = () => w.sent.map((s) => s.id)
  w.confirmedAssets = () => [...new Set([...w.landed.values()].filter((l) => !l.err).map((l) => l.id))]
  return w
}

function decodeTx(b64) {
  return getTransactionDecoder().decode(getBase64Encoder().encode(b64))
}
// The swap a transaction belongs to. A transaction whose blockhash the app replaced with a fresh one from getLatestBlockhash is matched by the output mint in its route.
function swapOf(w, b64) {
  const m = getCompiledTransactionMessageDecoder().decode(decodeTx(b64).messageBytes)
  return swapOfMessage(w, m)
}
function swapOfMessage(w, m) {
  const direct = w.swaps.get(m.lifetimeToken)
  if (direct) return direct
  const limit = w.fresh.get(m.lifetimeToken)
  if (limit === undefined) return undefined
  const route = m.instructions.find((ix) => m.staticAccounts[ix.programAddressIndex] === JUP)
  const exact = route && w.swapByRoute.get(routeKey(...[3, 4].map((i) => m.staticAccounts[route.accountIndices[i]]), route.data))
  if (exact) return { ...exact, lastValidBlockHeight: limit }
  const mint = m.staticAccounts.find((a) => w.swapByMint.has(a))
  return mint ? { ...w.swapByMint.get(mint), lastValidBlockHeight: limit } : undefined
}
// A purchase and the sale that checks its way back share their two mints and can share their amounts: the direction tells them apart.
const routeKey = (inMint, outMint, data) => inMint + ':' + outMint + ':' + Buffer.from(data).toString('hex')

// ---------- Jupiter's /build answer ----------

const POOL_PROGRAM = addr(150)
const POOL = [152, 153, 154, 155, 156].map(addr)
// A lookup table as the live answers use them: it holds the pool's accounts among many others.
export const TABLE = addr(170)
const TABLE_HOLDS = [...Array.from({ length: 40 }, (_, i) => addr(200 + i)), ...POOL]
// Routes to this token pass through another one, whose account the wallet has and Jupiter creates again all the same.
export const HOP_MINT = addr(160)

export const toWire = (ix) => ({
  programId: ix.programAddress,
  accounts: (ix.accounts ?? []).map((a) => ({ pubkey: a.address, isSigner: a.role >= AccountRole.READONLY_SIGNER, isWritable: (a.role & 1) === 1 })),
  data: getBase64Decoder().decode(ix.data ?? new Uint8Array()),
})
export const fromWire = (ix) => ({
  programAddress: address(ix.programId),
  accounts: ix.accounts.map((a) => ({ address: address(a.pubkey), role: (a.isSigner ? 2 : 0) + (a.isWritable ? 1 : 0) })),
  data: Uint8Array.from(getBase64Encoder().encode(ix.data)),
})
// What the route of a saved transaction promises: the amount quoted and its slippage in basis points.
export function signedRoute(b64) {
  const m = getCompiledTransactionMessageDecoder().decode(decodeTx(b64).messageBytes)
  const d = Buffer.from(m.instructions.find((ix) => m.staticAccounts[ix.programAddressIndex] === JUP).data)
  return { in: d.readBigUInt64LE(8), out: d.readBigUInt64LE(16), slip: BigInt(d.readUInt16LE(24)) }
}
// One step per pool: in, out, slippage 1%, no platform fee, nothing kept of a better price. Type 40 is the Raydium CLMM of the live answers.
export const routeData = (inAmount, outAmount, steps = 1) =>
  cat(ROUTE_V2, u64(inAmount), u64(outAmount), [100, 0], [0, 0], [0, 0], u32(steps), ...Array.from({ length: steps }, (_, i) => [40, 0x10, 0x27, i, i + 1]))
export const routeAccounts = ({ owner, from, to, inMint, outMint, inProgram, outProgram }) => [
  { address: owner, role: AccountRole.READONLY_SIGNER },
  { address: from, role: W },
  { address: to, role: W },
  { address: inMint, role: RO },
  { address: outMint, role: RO },
  { address: inProgram, role: RO },
  { address: outProgram, role: RO },
  { address: JUP, role: RO },
  { address: EVENTS, role: RO },
  { address: JUP, role: RO },
  // What follows the ten fixed accounts in a live answer: the pool's program, the owner once more, then the pool's own accounts.
  { address: POOL_PROGRAM, role: RO },
  { address: owner, role: RO },
  ...POOL.map((address) => ({ address, role: W })),
]
// The app sets the limit to 200,000 units and 150,000 a step, so this price is the 90 lamports of PRIORITY_LAMPORTS.
const priceIx = (steps) => ({ programAddress: COMPUTE, data: cat([3], u64(BigInt(Math.floor(9e7 / (200_000 + 150_000 * steps))))) })
export function wireBuild(w, { inputMint, outputMint, inAmount, outAmount }, { setup, route, cleanup = null, impact = '0.002', validFor = 150, hops = [] }, built) {
  const n = ++w.swapCount
  const bytes = Uint8Array.from({ length: 32 }, (_, i) => (i < 4 ? [n & 255, (n >> 8) & 255, 7, 9][i] : i * 3 + 1))
  const lastValidBlockHeight = w.height + validFor
  const record = { ...built, lastValidBlockHeight, inMint: inputMint, inAmount: BigInt(inAmount), outAmount: BigInt(outAmount) }
  w.swaps.set(getBase58Decoder().decode(bytes), record)
  w.swapByRoute.set(routeKey(inputMint, outputMint, route.data), record)
  if (!built.wayBack) w.swapByMint.set(built.mint, record)
  return {
    inputMint,
    outputMint,
    inAmount: String(inAmount),
    outAmount: String(outAmount),
    // Jupiter rounds its own field up, one unit above what the route enforces.
    otherAmountThreshold: String((BigInt(outAmount) * 99n + 99n) / 100n),
    swapMode: 'ExactIn',
    slippageBps: 100,
    priceImpactPct: impact,
    routePlan: [inputMint, ...hops].map((from, i) => ({
      bps: 10000,
      percent: 100,
      swapInfo: { ammKey: POOL[i], inAmount: String(inAmount), inputMint: from, label: 'Raydium CLMM', outAmount: String(outAmount), outputMint: hops[i] ?? outputMint },
    })),
    computeBudgetInstructions: [toWire(priceIx(hops.length + 1))],
    setupInstructions: setup.map(toWire),
    swapInstruction: toWire(route),
    cleanupInstruction: cleanup && toWire(cleanup),
    otherInstructions: [],
    tipInstruction: null,
    addressesByLookupTableAddress: { [TABLE]: TABLE_HOLDS },
    blockhashWithMetadata: { blockhash: [...bytes], fetchedAt: { nanos_since_epoch: 0, secs_since_epoch: Math.floor(clock.now / 1000) }, lastValidBlockHeight },
    transactionVersion: 0,
  }
}
export const isBuild = (url) => new URL(String(url)).pathname.endsWith('/build')
// Changes every swap Jupiter hands out from now on. setup() installs a clean network again.
export function onBuild(change) {
  const real = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    const res = await real(url, init)
    if (!isBuild(url) || res.status !== 200) return res
    const body = await res.json()
    return json(body.swapInstruction ? ((await change(body)) ?? body) : body)
  }
}
// Changes the instructions themselves: setup, route and whatever follows, in order.
export const rebuild = (change) =>
  onBuild((body) => {
    const all = [...body.setupInstructions, body.swapInstruction, ...(body.cleanupInstruction ? [body.cleanupInstruction] : []), ...body.otherInstructions].map(fromWire)
    const next = change(all).map(toWire)
    const at = next.findIndex((ix) => ix.programId === JUP)
    return { ...body, setupInstructions: next.slice(0, at), swapInstruction: next[at], cleanupInstruction: null, otherInstructions: next.slice(at + 1) }
  })
// One purchase built and put together by the app's own code, for tests that run the checks on their own.
export async function builtSwap(ctx, mint, micros) {
  const J = await import(pathToFileURL(path.join(SRC, 'features/basket/util/jupiter.ts')).href + '?gen=' + ctx.app.gen)
  const owner = ctx.wallet.account.address
  const { body } = await J.askJupiter({ amount: BigInt(micros), inputMint: USDC, outputMint: mint, taker: owner })
  return { ...J.assemble(body, owner), outAmount: body.outAmount, routeMints: body.routePlan.flatMap((r) => [r.swapInfo.inputMint, r.swapInfo.outputMint]) }
}

const createFor = (create, hopAta) => ({ ...create, accounts: create.accounts.map((a, i) => (i === 1 ? { ...a, address: hopAta } : i === 3 ? { ...a, address: HOP_MINT } : i === 5 ? { ...a, address: TOKEN } : a)) })
async function buildSwap(w, q, owner) {
  const cfg = w.mints[q.outputMint]
  const usdcAta = await ataOf(owner, TOKEN, USDC)
  const outAta = await ataOf(owner, TOKEN22, q.outputMint)
  const tamper = cfg.tamper
  const drainAta = await ataOf(owner, TOKEN, addr(190))
  const wsolAta = await ataOf(owner, TOKEN, WSOL)
  const route = {
    programAddress: JUP,
    data: routeData(tamper === 'amount' ? BigInt(q.inAmount) + 1n : q.inAmount, q.outAmount, cfg.hop ? 2 : 1),
    accounts: [
      ...routeAccounts({ owner, from: usdcAta, to: outAta, inMint: USDC, outMint: q.outputMint, inProgram: TOKEN, outProgram: TOKEN22 }),
      ...(cfg.touches || cfg.sim === 'otherTokenDrop' || cfg.sim === 'shortAccounts' ? [{ address: drainAta, role: W }] : []),
      ...(cfg.wsol ? [{ address: wsolAta, role: W }] : []),
      ...(cfg.pool ? [{ address: addr(151), role: W }] : []),
    ],
  }
  const create = {
    programAddress: ATAP,
    data: Uint8Array.from([1]),
    accounts: [
      { address: tamper === 'payer' ? addr(200) : owner, role: WS },
      { address: outAta, role: W },
      { address: owner, role: WS },
      { address: q.outputMint, role: RO },
      { address: SYSTEM, role: RO },
      { address: TOKEN22, role: RO },
    ],
  }
  w.accts.set(usdcAta, { kind: 'usdc' })
  w.accts.set(outAta, { kind: 'out', mint: q.outputMint })
  w.accts.set(drainAta, { kind: 'other', mint: addr(190), amount: 5_000_000n })
  if (cfg.wsol) w.accts.set(wsolAta, { kind: 'other', mint: WSOL, amount: 3_000_000_000n })
  // Live /build sends the create of every account a route touches, whether it exists or not.
  const setup = [create]
  if (cfg.hop) {
    const hopAta = await ataOf(owner, TOKEN, HOP_MINT)
    w.accts.set(hopAta, { amount: 0n, kind: 'other', mint: HOP_MINT })
    setup.push(createFor(create, hopAta))
    route.accounts.push({ address: hopAta, role: W })
  }
  return wireBuild(w, q, { hops: cfg.hop ? [HOP_MINT] : [], impact: cfg.impact, route, setup, validFor: cfg.validFor }, { creates: [outAta], id: cfg.id, mint: q.outputMint })
}

// A sale of a held stock for USDC, shaped like Jupiter's: the route spends from the owner's stock account and pays the owner's USDC account.
async function buildSale(w, q, owner) {
  const cfg = w.mints[q.inputMint]
  const stockAta = await ataOf(owner, TOKEN22, q.inputMint)
  const usdcAta = await ataOf(owner, TOKEN, USDC)
  const route = {
    programAddress: JUP,
    data: routeData(q.inAmount, q.outAmount, cfg.hop ? 2 : 1),
    accounts: routeAccounts({ owner, from: stockAta, to: usdcAta, inMint: q.inputMint, outMint: USDC, inProgram: TOKEN22, outProgram: TOKEN }),
  }
  const create = {
    programAddress: ATAP,
    data: Uint8Array.from([1]),
    accounts: [
      { address: owner, role: WS },
      { address: usdcAta, role: W },
      { address: owner, role: WS },
      { address: USDC, role: RO },
      { address: SYSTEM, role: RO },
      { address: TOKEN, role: RO },
    ],
  }
  w.accts.set(usdcAta, { kind: 'usdc' })
  // Selling exactly what the last purchase pays out is the app pricing its way back: nobody signs it, and the purchase stays the swap this stock is known by.
  const bought = w.swapByMint.get(q.inputMint)
  const wayBack = !!bought && !bought.sale && bought.outAmount === BigInt(q.inAmount)
  if (!wayBack) w.accts.set(stockAta, { kind: 'held', mint: q.inputMint })
  const setup = [create]
  if (cfg.hop) {
    const hopAta = await ataOf(owner, TOKEN, HOP_MINT)
    w.accts.set(hopAta, { amount: 0n, kind: 'other', mint: HOP_MINT })
    setup.push(createFor(create, hopAta))
    route.accounts.push({ address: hopAta, role: W })
  }
  return wireBuild(w, q, { hops: cfg.hop ? [HOP_MINT] : [], impact: cfg.impact, route, setup, validFor: cfg.validFor }, { creates: [usdcAta], id: cfg.id, mint: q.inputMint, sale: true, wayBack })
}

async function validSignature(tx) {
  const [payer, sig] = Object.entries(tx.signatures)[0] ?? []
  if (!sig) return false
  return verifySignature(await getPublicKeyFromAddress(address(payer)), sig, tx.messageBytes)
}

export class RpcFault extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

// Puts a signed transaction through the node's front door and applies the leg's fate.
export async function submit(w, b64) {
  const tx = decodeTx(b64)
  const swap = swapOf(w, b64)
  const sig = getSignatureFromTransaction(tx)
  const attempt = { sig, id: swap?.id, tx: b64, accepted: false }
  w.sent.push(attempt)
  if (!(await validSignature(tx))) throw new RpcFault(-32003, 'Transaction signature verification failure')
  if (!swap) throw new RpcFault(-32002, 'Unknown blockhash')
  if (w.height > swap.lastValidBlockHeight) throw new RpcFault(-32002, 'Transaction simulation failed: Blockhash not found')
  attempt.accepted = true
  if (!w.landed.has(sig)) {
    const fate = w.cfg(swap.id).fate
    if (fate === 'confirm') {
      w.landed.set(sig, { id: swap.id, err: null, status: 'confirmed', slot: w.height + (w.slotOffset ?? 0) })
      if (swap.sale) {
        w.usdc += Number(swap.outAmount)
        w.hold[swap.mint] -= swap.inAmount
        w.noUsdcAta = false
      } else if (swap.inMint === USDC) w.usdc -= Number(swap.inAmount)
      else if (swap.inMint === WSOL) w.lamports -= Number(swap.inAmount)
    }
    if (fate === 'fail')
      w.landed.set(sig, { id: swap.id, err: w.cfg(swap.id).err ?? { InstructionError: [3, { Custom: 6001 }] }, status: 'confirmed', slot: w.height + (w.slotOffset ?? 0) })
    if (fate === 'processed') w.landed.set(sig, { id: swap.id, err: null, status: 'processed', slot: w.height + (w.slotOffset ?? 0) })
  }
  return sig
}

// What the chain holds before the swap: the owner's SOL, the USDC account, an output account that already exists, and an account the route has no business touching.
function before(w, key) {
  if (key === w.owner) return account(w.lamports, SYSTEM)
  if (key === addr(151)) return account(RENT, SYSTEM)
  if (POOL.includes(key)) return account(RENT, POOL_PROGRAM, new Uint8Array(8))
  const a = w.accts.get(key)
  if (a?.kind === 'usdc') return w.noUsdcAta ? null : account(RENT, TOKEN, tokenData({ mint: USDC, owner: w.owner, amount: w.usdc }))
  if (a?.kind === 'held') return w.hold[a.mint] === undefined ? null : account(RENT, TOKEN22, tokenData({ mint: a.mint, owner: w.owner, amount: w.hold[a.mint] }))
  if (a?.kind === 'other') return account(RENT, TOKEN, tokenData({ mint: a.mint, owner: w.owner, amount: a.amount }))
  if (!w.existing.has(key)) return null
  if (a?.kind === 'out') return account(RENT, TOKEN22, tokenData({ mint: a.mint, owner: w.owner, amount: 0 }))
  return account(RENT, TOKEN22)
}

// What the simulation says the same accounts hold afterwards. w.cfg(id).sim bends one thing at a time.
const lamportsNeeded = (w, swap) =>
  FEE_LAMPORTS + PRIORITY_LAMPORTS + (swap.creates.some((k) => before(w, k) === null) ? BigInt(w.rent ?? RENT) : 0n)

// The node refuses a simulation the owner cannot pay for: not enough USDC for the swap, or not enough SOL for the fee and the new account.
const unaffordable = (w, swap) =>
  (swap.sale ? (w.hold[swap.mint] ?? 0n) : BigInt(w.usdc)) < swap.inAmount
    ? { InstructionError: [2, { Custom: 1 }] }
    : BigInt(w.lamports) < lamportsNeeded(w, swap)
      ? { InsufficientFundsForRent: { account_index: 0 } }
      : null

// What the pool pays now against what was quoted: w.cfg(id).priceNow, 1 unless a test moves the price. The program itself fails a swap that pays under the floor in its bytes.
const credit = (w, swap) => (swap.outAmount * BigInt(Math.round((w.cfg(swap.id).priceNow ?? 1) * 1e6))) / 1_000_000n
const slipped = (w, swap) => (credit(w, swap) < (swap.outAmount * 9_900n) / 10_000n ? { InstructionError: [4, { Custom: 6001 }] } : null)

function after(w, swap, key) {
  const mode = w.cfg(swap.id).sim
  const a = w.accts.get(key)
  const was = before(w, key)
  if (key === w.owner) {
    const paid = lamportsNeeded(w, swap) + (mode === 'solDrain' ? 100_000_000n : mode === 'solDrainOne' ? 1n : 0n)
    return account(BigInt(w.lamports) - paid + (mode === 'wsolClosed' ? BigInt(RENT) : 0n), SYSTEM)
  }
  if (swap.sale && a?.kind === 'usdc') {
    const paid = mode === 'saleLowCredit' ? swap.outAmount / 2n : credit(w, swap)
    return account(RENT, TOKEN, tokenData({ mint: USDC, owner: w.owner, amount: (w.noUsdcAta ? 0n : BigInt(w.usdc)) + paid }))
  }
  if (swap.sale && a?.kind === 'held') return account(RENT, TOKEN22, tokenData({ mint: a.mint, owner: w.owner, amount: (w.hold[a.mint] ?? 0n) - swap.inAmount }))
  if (a?.kind === 'usdc') {
    if (mode === 'closed') return null
    const spent = mode === 'spend95' ? (swap.inAmount * 95n) / 100n : mode === 'spend94' ? (swap.inAmount * 94n) / 100n : swap.inAmount + (mode === 'wrongDebit' ? 1n : 0n)
    return account(RENT, TOKEN, tokenData({ mint: USDC, owner: w.owner, amount: BigInt(w.usdc) - spent, delegate: mode === 'newDelegate' ? addr(120) : undefined }))
  }
  if (a?.kind === 'out') {
    const floor = (swap.outAmount * 9_900n) / 10_000n
    const got = { priceNow: credit(w, swap), missingCredit: 0n, lowCredit: swap.outAmount / 2n, creditMin: floor, creditMinMinus1: floor - 1n }[mode ?? 'priceNow'] ?? swap.outAmount
    return account(
      RENT,
      TOKEN22,
      tokenData({
        mint: a.mint,
        owner: mode === 'newOwner' ? addr(121) : w.owner,
        amount: got,
        closeAuthority: mode === 'closeAuthority' ? addr(122) : undefined,
        delegate: mode === 'outDelegate' ? addr(123) : undefined,
      }),
    )
  }
  if (a?.kind === 'other' && a.mint === WSOL) {
    if (mode === 'wsolClosed') return null
    if (mode === 'wsolSpent') return account(RENT, TOKEN, tokenData({ mint: WSOL, owner: w.owner, amount: a.amount - 1000n }))
  }
  if (a?.kind === 'other' && mode === 'otherTokenDrop') return account(RENT, TOKEN, tokenData({ mint: a.mint, owner: w.owner, amount: a.amount - 1000n }))
  return was
}

async function rpc(w, method, params) {
  const ctx = { context: { slot: w.height + (w.slotOffset ?? 0) } }
  if (w.rpcDown?.has(method)) throw new RpcFault(-32005, 'Node is behind')
  if ((method === 'simulateTransaction' || method === 'getMultipleAccounts') && w.lagSlot !== undefined && params[1]?.minContextSlot > w.lagSlot)
    throw new RpcFault(-32016, 'Minimum context slot has not been reached')
  switch (method) {
    case 'getBalance':
      return { ...ctx, value: w.lamports }
    case 'getTokenAccountsByOwner':
      return {
        ...ctx,
        value: [
          {
            pubkey: addr(50),
            account: {
              data: {
                program: 'spl-token',
                space: 165,
                parsed: { type: 'account', info: { tokenAmount: { amount: String(w.usdc), decimals: 6, uiAmount: w.usdc / 1e6, uiAmountString: String(w.usdc / 1e6) } } },
              },
              executable: false,
              lamports: RENT,
              owner: String(TOKEN),
              rentEpoch: 0,
              space: 165,
            },
          },
        ],
      }
    case 'getAccountInfo': {
      const key = params[0]
      if (w.mints[key])
        return { ...ctx, value: { ...account(RENT, TOKEN22), data: { program: 'spl-token-2022', space: 82, parsed: { type: 'mint', info: { decimals: 8, ...(w.mints[key].mintInfo ?? {}) } } } } }
      for (const mint of Object.keys(w.hold)) {
        if (key !== (await ataOf(w.owner, TOKEN22, mint))) continue
        const info = { mint, owner: w.owner, state: w.frozen?.has(mint) ? 'frozen' : 'initialized', tokenAmount: { amount: String(w.hold[mint]), decimals: 8 } }
        return { ...ctx, value: { ...account(RENT, TOKEN22), data: { program: 'spl-token-2022', space: 165, parsed: { type: 'account', info } } } }
      }
      return { ...ctx, value: null }
    }
    case 'getMultipleAccounts':
      return {
        ...ctx,
        value: params[0].map((a) =>
          a === TABLE
            ? { data: { parsed: { info: { addresses: TABLE_HOLDS, deactivationSlot: '18446744073709551615', lastExtendedSlot: '1', lastExtendedSlotStartIndex: 0 }, type: 'lookupTable' }, program: 'address-lookup-table', space: 1496 }, executable: false, lamports: 1, owner: 'AddressLookupTab1e1111111111111111111111111', space: 1496 }
            : before(w, a),
        ),
      }
    case 'simulateTransaction': {
      const swap = swapOf(w, params[0])
      w.capture.simulate.push({ id: swap?.id, config: params[1] })
      const mode = swap && w.cfg(swap.id).sim
      const accounts =
        mode === 'unreadable' ? null : params[1].accounts?.addresses?.map((a) => after(w, swap, a)).slice(0, mode === 'shortAccounts' ? -1 : undefined)
      return {
        ...ctx,
        value: { err: swap && (w.cfg(swap.id).simErr ?? unaffordable(w, swap) ?? slipped(w, swap)), logs: [], accounts: accounts ?? null, unitsConsumed: 1, returnData: null },
      }
    }
    case 'getFeeForMessage': {
      // A node reports no fee for a message whose blockhash has run out.
      const used = getCompiledTransactionMessageDecoder().decode(getBase64Encoder().encode(params[0])).lifetimeToken
      if (w.height > (w.fresh.get(used) ?? w.swaps.get(used)?.lastValidBlockHeight ?? Infinity)) return { ...ctx, value: null }
      return { ...ctx, value: w.feeUnreadable ? null : Number(FEE_LAMPORTS + PRIORITY_LAMPORTS + BigInt(w.extraFee ?? 0)) }
    }
    case 'getMinimumBalanceForRentExemption':
      return w.rent ?? (w.rentPerByte ?? 6960) * (Number(params[0]) + 128)
    case 'sendTransaction':
      return submit(w, params[0])
    case 'getBlockHeight':
      return w.height
    case 'getSlot':
      return w.height + (w.slotOffset ?? 0)
    case 'getEpochInfo':
      return { absoluteSlot: w.height + (w.slotOffset ?? 0), blockHeight: w.height, epoch: 1, slotIndex: 0, slotsInEpoch: 432000, transactionCount: null }
    case 'getFirstAvailableBlock':
      return w.firstBlock ?? 0
    case 'getBlockTime':
      return w.chainNow === null ? null : Math.floor((w.chainNow ?? clock.now) / 1000)
    case 'getLatestBlockhash': {
      const n = ++w.freshCount
      const blockhash = getBase58Decoder().decode(Uint8Array.from({ length: 32 }, (_, i) => (i < 4 ? [n & 255, (n >> 8) & 255, 11, 13][i] : i * 5 + 2)))
      const lastValidBlockHeight = w.height + (w.freshValidFor ?? 150)
      w.fresh.set(blockhash, lastValidBlockHeight)
      return { ...ctx, value: { blockhash, lastValidBlockHeight } }
    }
    case 'getSignaturesForAddress': {
      const a = w.accts.get(params[0])
      if (a?.kind !== 'out' || w.historyHidden) return []
      return [...w.landed]
        .filter(([, l]) => w.mintOf(l.id) === a.mint && !l.err)
        .map(([signature, l]) => ({ signature, slot: l.slot, err: null, memo: null, blockTime: null, confirmationStatus: l.status }))
    }
    case 'getTransaction': {
      const l = w.landed.get(params[0])
      if (!l) return null
      const mint = w.mintOf(l.id)
      const spend = (amount) => ({ accountIndex: 4, mint: USDC, owner: w.owner, programId: TOKEN, uiTokenAmount: { amount, decimals: 6, uiAmount: null, uiAmountString: amount } })
      const row = (amount) => ({ accountIndex: 3, mint, owner: w.owner, programId: TOKEN22, uiTokenAmount: { amount, decimals: 8, uiAmount: null, uiAmountString: amount } })
      return {
        slot: l.slot,
        blockTime: null,
        version: 0,
        transaction: { signatures: [params[0]], message: { accountKeys: [], header: { numReadonlySignedAccounts: 0, numReadonlyUnsignedAccounts: 0, numRequiredSignatures: 1 }, instructions: [], recentBlockhash: '' } },
        meta: {
          err: l.err,
          fee: Number(FEE_LAMPORTS),
          preBalances: [],
          postBalances: [],
          innerInstructions: [],
          logMessages: [],
          preTokenBalances: [row('0'), spend(String(w.usdc))],
          postTokenBalances: [row(String(w.swapByMint.get(mint).outAmount)), spend(String(BigInt(w.usdc) - w.swapByMint.get(mint).inAmount))],
          rewards: [],
        },
      }
    }
    case 'getSignatureStatuses':
      return {
        context: { slot: w.height + (w.slotOffset ?? 0) - (w.statusLag ?? 0) },
        value: params[0].map((sig) => {
          const l = w.landed.get(sig)
          if (!l || (l.old && !params[1]?.searchTransactionHistory)) return null
          return { slot: l.slot, confirmations: null, err: l.err, confirmationStatus: l.status }
        }),
      }
    default:
      throw new Error('fake RPC has no ' + method)
  }
}

async function route(w, url, init) {
  const u = new URL(url)
  if (u.host === 'api.mainnet-beta.solana.com') {
    const { id, method, params } = JSON.parse(init.body)
    try {
      return json({ jsonrpc: '2.0', id, result: await rpc(w, method, params) })
    } catch (e) {
      if (e instanceof RpcFault) return json({ jsonrpc: '2.0', id, error: { code: e.code, message: e.message } })
      throw e
    }
  }
  if (u.host === 'api.jup.ag' && u.pathname === '/swap/v2/build') {
    const q = Object.fromEntries(u.searchParams)
    w.capture.quote.push(q)
    const ask = { inputMint: q.inputMint, outputMint: q.outputMint, inAmount: q.amount }
    const sale = q.outputMint === USDC && w.mints[q.inputMint]
    const cfg = sale || w.mints[q.outputMint]
    if (!cfg || cfg.noRoute) return json({ error: 'No routes found' }, 400)
    if (cfg.noSwap) return json({ error: 'Cannot build swap' }, 500)
    if (sale) {
      const out = BigInt(Math.floor(Number(q.amount) * (cfg.sellRate ?? cfg.usdPerRaw ?? 1)))
      return json({ ...(await buildSale(w, { ...ask, outAmount: String(out) }, q.taker)), ...(cfg.saleQuoteLies ?? {}) })
    }
    const out = BigInt(Math.floor(Number(q.amount) * cfg.rate * (cfg.outScale ?? 1)))
    const paidMicros = q.inputMint === WSOL ? (Number(q.amount) * w.solUsdMicros) / 1e9 : Number(q.amount)
    if (out > 0n) cfg.usdPerRaw = paidMicros / Number(out)
    return json({ ...(await buildSwap(w, { ...ask, outAmount: String(out) }, q.taker)), ...(cfg.quoteLies ?? {}) })
  }
  if (u.host === 'shelf-api-rose.vercel.app' && u.pathname === '/api/app') return json(w.appConfig ?? { jupiter: { host: 'api.jup.ag', version: 2 }, minVersion: null })
  if (u.host === 'shelf-api-rose.vercel.app' && u.pathname === '/api/country') return json({ country: 'AE', issuers: w.issuers ?? ['xStocks', 'Ondo Finance'] })
  if (u.host === 'shelf-api-rose.vercel.app' && u.pathname === '/api/basket') {
    const ids = u.searchParams.get('ids').split(',').filter(Boolean)
    const micros = u.searchParams.get('micros').split(',').filter(Boolean).map(Number)
    const index = u.searchParams.get('index')
    const leg = (id, m) => {
      const s = w.shelf[id]
      return s && { issuer: 'xStocks', reference: 100, referenceSource: 'coingecko', referenceAt: new Date(clock.now - 3_600_000).toISOString(), ...s, image: null, price: 100, micros: m }
    }
    const answer = json({ legs: ids.map((id, i) => leg(id, micros[i])).filter(Boolean), index: index ? leg('sp500', Number(index)) : null, ...(w.solPrice === null ? {} : { solReference: { at: new Date(clock.now).toISOString(), price: w.solPrice ?? w.solUsdMicros / 1e6, source: 'coingecko' } }) })
    if (!w.noServerDate) answer.headers.set('date', new Date(w.serverNow ?? clock.now).toUTCString())
    return answer
  }
  throw new Error('fake network has no route for ' + url)
}

// The fetch double. A trap can kill the app at, or just after, any network call.
// One connection to the node: sends reach it in the order they were made, so a kill lands between two sends and never lets a later one answer first.
function inOrder(w, epoch) {
  const q = w.sendQueue?.epoch === epoch ? w.sendQueue : (w.sendQueue = { epoch, last: Promise.resolve() })
  const wait = q.last
  let done
  q.last = new Promise((r) => (done = r))
  return { wait, done }
}

export function installNetwork(w) {
  w.cfgByMint = (mint) => w.mints[mint] ?? {}
  globalThis.fetch = async (input, init) => {
    if (proc.dead) return dead()
    const e = proc.epoch
    const url = String(input)
    let name = new URL(url).pathname.split('/').pop()
    let params
    if (new URL(url).host === 'api.mainnet-beta.solana.com') {
      const body = JSON.parse(init.body)
      name = body.method
      params = body.params
    }
    const call = { name, url, params, n: w.calls.filter((c) => c.name === name).length + 1 }
    w.calls.push(call)
    w.onCall?.(call)
    const turn = name === 'sendTransaction' ? inOrder(w, e) : null
    try {
      if (turn) {
        await turn.wait
        if (e !== proc.epoch) return dead()
      }
      const trap = w.traps.find((t) => !t.hit && t.match(call))
      if (trap?.when === 'before') {
        trap.hit++
        kill()
        return dead()
      }
      const res = await route(w, url, init)
      if (trap?.when === 'after') {
        trap.hit++
        kill()
      }
      return e !== proc.epoch ? dead() : res
    } finally {
      turn?.done()
    }
  }
}

// ---------- wallet ----------

const flipLast = (b) => {
  const c = Uint8Array.from(b)
  c[c.length - 1] ^= 1
  return c
}

// A Mobile Wallet Adapter wallet that signs with a real key. behaviour is read on every request: a function (txs, ctx) -> action.
//   'sign' (default) | 'decline' | { fewer: n } | { alter: i } | { throw: error } | 'hang'
export async function makeWallet(w, opts = {}) {
  const signer = await generateKeyPairSigner()
  w.owner = signer.address
  const caps = opts.caps === undefined ? { max_transactions_per_request: 10, features: ['solana:signTransactions'] } : opts.caps
  const wallet = {
    account: { address: signer.address },
    chain: opts.chain ?? 'solana:mainnet',
    signer,
    caps,
    behaviour: opts.behaviour ?? (() => 'sign'),
    calls: { sign: [], signAndSend: [], caps: 0 },
    async connectAnd(fn) {
      wallet.calls.caps++
      if (opts.connectFails) throw new Error('wallet closed')
      return fn({ getCapabilities: async () => wallet.caps })
    },
    async signTransactions(txs) {
      const e = proc.epoch
      const request = wallet.calls.sign.length + 1
      wallet.calls.sign.push(txs.map((t) => swapOfMessage(w, getCompiledTransactionMessageDecoder().decode(t.messageBytes))?.id))
      if (proc.dead) return dead()
      const act = wallet.behaviour(txs, { request, mode: 'sign' })
      if (act?.wait) await act.wait
      if (act === 'hang') return dead()
      if (act === 'decline') throw Object.assign(new Error('User declined'), { code: -1 })
      if (act?.throw) throw act.throw
      const signed = await Promise.all(txs.map((t) => signTransaction([signer.keyPair], t)))
      if (e !== proc.epoch) return dead()
      if (act?.fewer !== undefined) return signed.slice(0, act.fewer)
      if (act === 'reorder') return signed.reverse()
      if (act?.resign) {
        const wrong = { junk: () => new Uint8Array(64).fill(7), none: () => null, other: async (t) => new Uint8Array(await crypto.subtle.sign('Ed25519', signer.keyPair.privateKey, flipLast(t.messageBytes))) }
        return Promise.all(signed.map(async (s) => ({ ...s, signatures: { ...s.signatures, [signer.address]: await wrong[act.resign](s) } })))
      }
      if (act?.alter !== undefined) return signed.map((s, i) => (i === act.alter ? { ...s, messageBytes: flipLast(s.messageBytes) } : s))
      return signed
    },
    async signAndSendTransactions(txs) {
      const e = proc.epoch
      const request = wallet.calls.signAndSend.length + 1
      wallet.calls.signAndSend.push(txs.map((t) => swapOfMessage(w, getCompiledTransactionMessageDecoder().decode(t.messageBytes))?.id))
      if (proc.dead) return dead()
      const act = wallet.behaviour(txs, { request, mode: 'signAndSend' })
      if (act?.wait) await act.wait
      if (act === 'hang') return dead()
      if (act === 'decline') throw Object.assign(new Error('User declined'), { code: -1 })
      if (act?.throw) throw act.throw
      const signed = await Promise.all(txs.map((t) => signTransaction([signer.keyPair], t)))
      const sigs = []
      for (const s of signed) {
        await submit(w, getBase64EncodedWireTransaction(s))
        sigs.push(Uint8Array.from(getBase58Encoder().encode(getSignatureFromTransaction(s))))
      }
      if (act?.killAfterSend) {
        kill()
        return dead()
      }
      if (e !== proc.epoch) return dead()
      return act?.fewer !== undefined ? sigs.slice(0, act.fewer) : sigs
    },
  }
  return wallet
}


// ---------- app boot, disk ----------

let gen = 0

// A fresh app process: every module loads again and reads what the disk holds. The disk and the chain are not reset.
export async function boot() {
  for (let i = 0; i < 3; i++) await tick()
  proc.dead = false
  gen++
  const load = (rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + gen)
  const [buy, orders, spend, basket] = await Promise.all([
    load('features/basket/util/buy-basket.ts'),
    load('features/basket/data-access/basket-orders.ts'),
    load('features/basket/data-access/spend-store.ts'),
    load('features/basket/util/basket.ts'),
  ])
  return { buy, orders, spend, basket, gen }
}

// The app is killed wherever it is and opened again from what the disk holds.
export async function restart(ctx) {
  kill()
  ctx.app = await boot()
  return ctx.app
}

export const sigOfTx = (b64) => getSignatureFromTransaction(decodeTx(b64))
export const assetsOfTx = (w, b64) => w.assetOfTx(b64)
export const sigsByAsset = (w) => {
  const out = {}
  for (const s of w.sent) (out[s.id] ??= new Set()).add(s.sig)
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, [...v]]))
}
export const refuses = (ctx, promise, re, Kind = 'BasketError') =>
  import('node:assert/strict').then(({ default: assert }) =>
    assert.rejects(promise, (e) => e instanceof ctx.app.buy[Kind] && re.test(e.message), String(re)),
  )

export const diskOrders = () => JSON.parse(disk.get('basket:orders') ?? '[]')
export const diskSpend = () => JSON.parse(disk.get('spend:spend') ?? '{}')
export const wipeDisk = () => disk.clear()

// One fully wired test: world, network, wallet, a booted app and a spend record that plans a basket from the given habits.
export async function setup({ habits = [['nflx', 200], ['aapl', 150], ['tsla', 150]], budget = 5_000_000, country = 'AE', wallet: walletOpts, worldTweaks } = {}) {
  // The previous test's app is dead: its poll loops must not write to this test's disk or talk to this test's chain.
  kill()
  for (let i = 0; i < 3; i++) await tick()
  wipeDisk()
  clock.now = new Date(2026, 11, 28, 12, 0, 0).getTime()
  const world = makeWorld()
  worldTweaks?.(world)
  installNetwork(world)
  const wallet = await makeWallet(world, walletOpts)
  const app = await boot()
  app.spend.setCurrency('USD')
  app.spend.setCountry(country)
  app.spend.setBudget(budget)
  for (const [assetId, amountCents] of habits)
    app.spend.addHabit({ assetId, name: assetId, image: null, amountCents, every: 'week' })
  return { world, wallet, app }
}

export function planOf(app, over = {}) {
  const s = app.spend.getSpend()
  return app.basket.planBasket({
    entries: s.entries,
    habits: s.habits,
    budgetMicros: s.budgetMicros,
    week: app.basket.openWeek(Date.now()),
    currency: s.currency,
    ...over,
  })
}

export async function quote(ctx, over) {
  return ctx.app.buy.quoteBasket(planOf(ctx.app, over), ctx.wallet.account.address, ctx.wallet)
}

// A retry as the app does it: the review first (nothing opens the wallet), then the purchase from that review.
export async function retry(ctx, orderId, wallet = ctx.wallet, opts) {
  const order = ctx.app.orders.getOrders().find((o) => o.id === orderId) ?? { id: orderId, legs: [] }
  const quoted = await ctx.app.buy.quoteRetry(order, order.legs.map((l) => l.assetId), wallet)
  return ctx.app.buy.retryLegs(orderId, wallet, quoted, opts)
}

export const legStates = (orders = diskOrders()) =>
  Object.fromEntries(orders.flatMap((o) => o.legs.map((l) => [l.assetId, l.status])))
