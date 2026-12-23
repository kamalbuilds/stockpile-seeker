import {
  getBase58Decoder,
  getBase64Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
  type Address,
  type Transaction,
  type TransactionMessageBytesBase64,
} from '@solana/kit'
import type { useMobileWallet } from '@wallet-ui/react-native-kit'

import { shelfApi, type BasketLeg } from '@/features/shelf/data-access/shelf-api'
import { rawUiAmount, sharesFromRaw, validMultiplier } from '@/features/shelf/util/shares'
import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'

import { chain, getOrders, orderStore, settleOrder } from '../data-access/basket-orders'
import { getSpend } from '../data-access/spend-store'
import { buyBlock, dropLegs, INDEX_LEG, openWeek, resolvePlan, type BasketPlan } from './basket'
import {
  adoptSignatures,
  broadcast,
  lockedAssets,
  releaseIntents,
  restartLegs,
  retryableLegs,
  startOrder,
  type Order,
  type OrderLeg,
} from './order'
import { SWAP_SLIPPAGE_BPS, SwapVerifyError, USDC, verifyBuySwap } from './verify-swap'

const JUP = 'https://lite-api.jup.ag/swap/v1'
const WSOL = 'So11111111111111111111111111111111111111112'
const MAX_IMPACT_PCT = 1
// A quote older than this is never signed: the prices behind it have moved.
const MAX_QUOTE_AGE_MS = 120_000
// At buy time a leg must still return at least this share of the amount shown; a retry allows more drift because time has passed.
const MIN_OUT_PERCENT = 98n
const RETRY_MIN_OUT_PERCENT = 95n

export type Wallet = ReturnType<typeof useMobileWallet>

// A plain-language reason shown to the user.
export class BasketError extends Error {}
// One leg cannot be bought right now. The others may still go ahead.
export class LegRefused extends BasketError {}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const dollars = (micros: number) => '$' + (micros / 1e6).toFixed(2)

export interface Support {
  mode: 'sign' | 'signAndSend' | 'none'
  maxPerRequest: number
}

interface Capabilities {
  max_transactions_per_request?: number
  features?: readonly string[]
  supports_sign_and_send_transactions?: boolean
}

const supportCache = new Map<string, Support>()

// Reads what the wallet can do, once per account. signTransactions is optional in the wallet spec: a wallet that lacks it signs and sends in one step.
// A maximum that is missing or not a positive whole number counts as one transaction per approval.
export async function walletSupport(wallet: Wallet, owner: string): Promise<Support> {
  const hit = supportCache.get(owner)
  if (hit) return hit
  const got: { caps?: Capabilities } = {}
  try {
    await wallet.connectAnd(async (w) => {
      got.caps = await (w as unknown as { getCapabilities(): Promise<Capabilities> }).getCapabilities()
    })
  } catch (e) {
    throw new BasketError('Could not read what your wallet supports: ' + message(e))
  }
  const caps = got.caps
  if (!caps) throw new BasketError('Your wallet did not say what it supports, so the basket cannot start.')
  const max = caps.max_transactions_per_request
  const maxPerRequest = typeof max === 'number' && Number.isInteger(max) && max > 0 ? max : 1
  const features = caps.features ?? []
  const mode: Support['mode'] = !features.length
    ? 'sign'
    : features.includes('solana:signTransactions')
      ? 'sign'
      : features.includes('solana:signAndSendTransaction') || caps.supports_sign_and_send_transactions
        ? 'signAndSend'
        : 'none'
  const out = { mode, maxPerRequest }
  supportCache.set(owner, out)
  return out
}

const approvalsFor = (legs: number, s: Support) => Math.ceil(legs / s.maxPerRequest)

async function jup(path: string, init?: RequestInit): Promise<Response> {
  for (let i = 0; i < 4; i++) {
    const res = await fetch(JUP + path, init)
    if (res.status !== 429) return res
    await sleep(700 * 2 ** i)
  }
  throw new BasketError('Jupiter is busy right now. Try again in a minute.')
}

interface JupQuote {
  inAmount: string
  outAmount: string
  priceImpactPct: string
  [k: string]: unknown
}

async function jupQuote(inputMint: string, outputMint: string, amount: bigint): Promise<JupQuote> {
  const res = await jup(
    `/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=${SWAP_SLIPPAGE_BPS}&restrictIntermediateTokens=true`,
  )
  const body = await res.json().catch(() => null)
  if (!res.ok || !body?.outAmount) throw new LegRefused(body?.error || 'No route for this token right now')
  return body as JupQuote
}

async function jupSwap(q: JupQuote, owner: string): Promise<{ swapTransaction: string; lastValidBlockHeight: number }> {
  const res = await jup('/swap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      quoteResponse: q,
      userPublicKey: owner,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 20000, priorityLevel: 'medium' } },
    }),
  })
  const body = await res.json().catch(() => null)
  if (!res.ok || !body?.swapTransaction || !Number.isInteger(body.lastValidBlockHeight))
    throw new LegRefused(body?.error || 'Jupiter could not build this swap')
  return body
}

export interface LegSpec {
  assetId: string
  kind: 'company' | 'index'
  name: string
  symbol: string
  image: string | null
  mint: string
  decimals: number
  multiplier: number
  micros: number
}

interface Prepared {
  spec: LegSpec
  outAmount: string
  priceImpactPct: number
  txBase64: string
  lastValidBlockHeight: number
  feeLamports: number
  rentLamports: number
  newAccounts: number
}

// Quote, build, verify and dry-run one buy. Anything the verifier refuses throws SwapVerifyError; anything else that stops only this leg throws LegRefused.
// Rent is read from the simulation: the lamports of each token account this swap creates that did not exist before.
async function prepareLeg(owner: string, spec: LegSpec, minOut?: bigint): Promise<Prepared> {
  const q = await jupQuote(USDC, spec.mint, BigInt(spec.micros))
  const impact = Number(q.priceImpactPct) * 100
  if (!Number.isFinite(impact)) throw new LegRefused('The price impact of this leg is unknown')
  if (impact > MAX_IMPACT_PCT)
    throw new LegRefused(
      `Buying ${dollars(spec.micros)} would move the price ${impact.toFixed(2)}%, over the ${MAX_IMPACT_PCT}% limit`,
    )
  if (minOut !== undefined && BigInt(q.outAmount) < minOut)
    throw new LegRefused('The price moved since you looked. Get a new quote.')
  const swap = await jupSwap(q, owner)
  const verified = await verifyBuySwap({
    txBase64: swap.swapTransaction,
    owner,
    outMint: spec.mint,
    micros: spec.micros,
    outAmount: q.outAmount,
    rpc: mainnetRpc,
  })
  const creates = verified.ataCreates as Address[]
  const [before, sim, fee] = await Promise.all([
    creates.length
      ? mainnetRpc.getMultipleAccounts(creates, { encoding: 'base64' }).send()
      : Promise.resolve({ value: [] as unknown[] }),
    mainnetRpc
      .simulateTransaction(swap.swapTransaction as Parameters<typeof mainnetRpc.simulateTransaction>[0], {
        encoding: 'base64',
        sigVerify: false,
        replaceRecentBlockhash: true,
        commitment: 'confirmed',
        ...(creates.length ? { accounts: { encoding: 'base64' as const, addresses: creates } } : {}),
      })
      .send(),
    mainnetRpc
      .getFeeForMessage(
        getBase64Decoder().decode(txFrom(swap.swapTransaction).messageBytes) as TransactionMessageBytesBase64,
        { commitment: 'confirmed' },
      )
      .send(),
  ])
  if (sim.value.err) throw new LegRefused('This swap would fail on chain right now, so it was stopped before signing')
  if (fee.value === null) throw new LegRefused('Could not read the network fee for this swap')
  const post = (sim.value as unknown as { accounts?: ({ lamports: bigint } | null)[] }).accounts ?? []
  let rentLamports = 0
  let newAccounts = 0
  creates.forEach((_, i) => {
    if (before.value[i] === null && post[i]) {
      rentLamports += Number(post[i]!.lamports)
      newAccounts++
    }
  })
  return {
    spec,
    outAmount: q.outAmount,
    priceImpactPct: impact,
    txBase64: swap.swapTransaction,
    lastValidBlockHeight: swap.lastValidBlockHeight,
    feeLamports: Number(fee.value) + verified.priorityLamports,
    rentLamports,
    newAccounts,
  }
}

const txFrom = (b64: string): Transaction => getTransactionDecoder().decode(getBase64Encoder().encode(b64))

async function balances(owner: string) {
  const [sol, tokens] = await Promise.all([
    mainnetRpc.getBalance(owner as Address, { commitment: 'confirmed' }).send(),
    mainnetRpc
      .getTokenAccountsByOwner(
        owner as Address,
        { mint: USDC as Address },
        { encoding: 'jsonParsed', commitment: 'confirmed' },
      )
      .send(),
  ])
  const usdcMicros = tokens.value.reduce(
    (s, a) =>
      s +
      Number(
        (a.account.data as { parsed: { info: { tokenAmount: { amount: string } } } }).parsed.info.tokenAmount.amount,
      ),
    0,
  )
  return { usdcMicros, lamports: Number(sol.value) }
}

export interface QuotedLeg extends LegSpec {
  outAmount: string
  shares: number
  priceImpactPct: number
  roundTripPct: number | null
  feeLamports: number
  rentLamports: number
  newAccounts: number
}

export interface BasketCost {
  feeLamports: number
  rentLamports: number
  totalLamports: number
  totalMicros: number
  pctOfBasket: number
  solUsdMicros: number
  newAccounts: number
}

export interface QuotedBasket {
  week: string
  owner: string
  budgetMicros: number
  legs: QuotedLeg[]
  plan: BasketPlan
  dropped: { assetId: string; name: string; reason: string }[]
  cost: BasketCost
  approvals: number
  mode: 'sign' | 'signAndSend'
  maxPerRequest: number
  balances: { usdcMicros: number; lamports: number }
  at: number
}

function gate(week: string) {
  const spend = getSpend()
  const block = buyBlock(spend.country)
  if (block) throw new BasketError(block)
  if (spend.skippedWeeks.includes(week)) throw new BasketError('You skipped this basket.')
  return spend
}

// One basket per period: any leg that is signed, sent or confirmed this period ends new quotes. Failed legs are retried, not requoted.
function assertNothingBought(week: string) {
  if (lockedAssets(getOrders(), week).size)
    throw new BasketError('This basket is already bought or in progress. Retry failed legs from its order.')
}

function specOf(id: string, micros: number, s: BasketLeg): LegSpec | string {
  const multiplier = validMultiplier(s.multiplier)
  if (multiplier === null || !s.mint || s.decimals === null)
    return 'The share size of this token could not be read, so it is not offered'
  return {
    assetId: id,
    kind: id === INDEX_LEG ? 'index' : 'company',
    name: s.name ?? s.symbol ?? id,
    symbol: s.symbol ?? '',
    image: s.image,
    mint: s.mint,
    decimals: s.decimals,
    multiplier,
    micros,
  }
}

// Builds the quote the user approves: every leg priced, built, verified and dry-run, the real total cost, and how many wallet approvals it takes.
export async function quoteBasket(plan: BasketPlan, owner: string, wallet: Wallet): Promise<QuotedBasket> {
  const now = Date.now()
  const week = openWeek(now)
  const spend = gate(week)
  assertNothingBought(week)
  const support = await walletSupport(wallet, owner)
  if (support.mode === 'none')
    throw new BasketError('Your wallet cannot sign transactions for a basket, so it cannot start.')

  const names = new Map<string, string>()
  const server = new Map<string, BasketLeg>()
  const prepared = new Map<string, Prepared>()
  const dropped: QuotedBasket['dropped'] = []

  const never = plan.legs.map((l) => l.assetId).filter((id) => spend.never.includes(id))
  for (const id of never) dropped.push({ assetId: id, name: id, reason: 'You chose never to buy this company' })
  const start = never.length ? dropLegs(plan, never) : plan

  const assess = async (p: BasketPlan) => {
    const res = await shelfApi.basket(
      p.legs.map((l) => l.assetId),
      p.legs.map((l) => l.micros),
      p.indexMicros || undefined,
    )
    const byId = new Map(res.legs.map((l) => [l.id, l]))
    const asked = [
      ...p.legs.map((l) => ({ id: l.assetId, micros: l.micros })),
      ...(p.indexMicros ? [{ id: INDEX_LEG, micros: p.indexMicros }] : []),
    ]
    const out: Record<string, string | null> = {}
    for (const { id, micros } of asked) {
      const s = id === INDEX_LEG ? res.index : byId.get(id)
      if (s) names.set(id, s.name ?? s.symbol ?? id)
      if (!s) out[id] = 'No live quote for this company right now'
      else if (!s.buyable) out[id] = s.reason ?? 'Not buyable right now'
      else if (s.micros !== micros) out[id] = 'The quote was for a different amount'
      else {
        const spec = specOf(id, micros, s)
        if (typeof spec === 'string') out[id] = spec
        else {
          const key = id + ':' + micros
          try {
            if (!prepared.has(key)) prepared.set(key, await prepareLeg(owner, spec))
            server.set(id, s)
            out[id] = null
          } catch (e) {
            if (e instanceof BasketError || e instanceof SwapVerifyError) out[id] = e.message
            else throw e
          }
        }
      }
    }
    return out
  }

  const resolved = await resolvePlan(start, assess)
  for (const d of resolved.dropped) dropped.push({ ...d, name: names.get(d.assetId) ?? d.assetId })
  const final = resolved.plan
  const ids = [
    ...final.legs.map((l) => ({ id: l.assetId, micros: l.micros })),
    ...(final.indexMicros ? [{ id: INDEX_LEG, micros: final.indexMicros }] : []),
  ]
  if (!ids.length)
    throw new BasketError(
      'Nothing in this basket can be bought right now.' +
        (dropped.length ? ' ' + dropped.map((d) => d.name + ': ' + d.reason).join('. ') : ''),
    )

  const legs: QuotedLeg[] = ids.map(({ id, micros }) => {
    const p = prepared.get(id + ':' + micros)!
    const s = server.get(id)!
    const shares = sharesFromRaw(rawUiAmount(p.outAmount, p.spec.decimals), p.spec.multiplier)
    if (shares === null) throw new BasketError('The share size of ' + p.spec.name + ' could not be read.')
    return {
      ...p.spec,
      outAmount: p.outAmount,
      shares,
      priceImpactPct: p.priceImpactPct,
      roundTripPct: s.roundTripPct ?? null,
      feeLamports: p.feeLamports,
      rentLamports: p.rentLamports,
      newAccounts: p.newAccounts,
    }
  })
  const budgetMicros = ids.reduce((s, l) => s + l.micros, 0)
  const sol = await jupQuote(WSOL, USDC, 1_000_000_000n)
  const cost = totalCost(legs, budgetMicros, Number(sol.outAmount))
  const bal = await balances(owner)
  return {
    week,
    owner,
    budgetMicros,
    legs,
    plan: final,
    dropped,
    cost,
    approvals: approvalsFor(legs.length, support),
    mode: support.mode,
    maxPerRequest: support.maxPerRequest,
    balances: bal,
    at: now,
  }
}

function totalCost(
  legs: { feeLamports: number; rentLamports: number; newAccounts: number }[],
  budgetMicros: number,
  solUsdMicros: number,
): BasketCost {
  const feeLamports = legs.reduce((s, l) => s + l.feeLamports, 0)
  const rentLamports = legs.reduce((s, l) => s + l.rentLamports, 0)
  const totalLamports = feeLamports + rentLamports
  const totalMicros = Math.ceil((totalLamports * solUsdMicros) / 1e9)
  return {
    feeLamports,
    rentLamports,
    totalLamports,
    totalMicros,
    pctOfBasket: (totalMicros / budgetMicros) * 100,
    solUsdMicros,
    newAccounts: legs.reduce((s, l) => s + l.newAccounts, 0),
  }
}

export interface BuiltLeg {
  spec: LegSpec
  outAmount: string
  txBase64: string
  lastValidBlockHeight: number
}

export interface Skipped {
  assetId: string
  reason: string
}

// MWA errors that mean the wallet signed nothing: declined, not authorized, bad payloads, too many payloads, no wallet, session cancelled.
const NOT_SIGNED_CODES = new Set<unknown>([-1, -2, -3, -5, 'ERROR_WALLET_NOT_FOUND', 'ERROR_ASSOCIATION_CANCELLED'])
const signedNothing = (e: unknown) => NOT_SIGNED_CODES.has((e as { code?: unknown })?.code)
const walletWords = (e: unknown) =>
  signedNothing(e) ? 'Nothing was signed in your wallet.' : 'Your wallet stopped before confirming: ' + message(e)

function legOf(b: BuiltLeg, over: Partial<OrderLeg>): OrderLeg {
  return {
    assetId: b.spec.assetId,
    name: b.spec.name,
    symbol: b.spec.symbol,
    mint: b.spec.mint,
    decimals: b.spec.decimals,
    multiplier: b.spec.multiplier,
    micros: b.spec.micros,
    outAmount: b.outAmount,
    signature: '',
    lastValidBlockHeight: b.lastValidBlockHeight,
    tx: b.txBase64,
    status: 'signed',
    misses: 0,
    attempt: 0,
    prevSignatures: [],
    error: null,
    updatedAt: Date.now(),
    ...over,
  }
}

const sameBytes = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  a.length === b.length && Array.from(a).every((x, i) => x === b[i])

const chunks = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n))

// The shared money step, for buys and later for sells. commit writes the legs to the order store; nothing is broadcast here.
// sign mode: sign everything, check the wallet changed nothing, then commit the signed legs. A later request that fails keeps the earlier signed legs.
// signAndSend mode: commit intent legs first (the signature is unknown until the wallet has sent), then adopt each signature; a wallet that reports it signed nothing releases its legs.
export async function signAndRecord(
  wallet: Wallet,
  support: Support,
  orderId: string,
  built: BuiltLeg[],
  commit: (legs: OrderLeg[]) => void,
): Promise<Skipped[]> {
  const skipped: Skipped[] = []
  const groups = chunks(built, support.maxPerRequest)
  if (support.mode === 'sign') {
    const signedLegs: OrderLeg[] = []
    for (const [gi, group] of groups.entries()) {
      try {
        const txs = group.map((b) => txFrom(b.txBase64))
        const signed = await wallet.signTransactions(txs)
        const legs = group.map((b, i) => {
          if (!sameBytes(signed[i].messageBytes, txs[i].messageBytes))
            throw new BasketError('Your wallet changed a transaction, so nothing was sent.')
          return legOf(b, {
            signature: getSignatureFromTransaction(signed[i]),
            tx: getBase64EncodedWireTransaction(signed[i]),
          })
        })
        signedLegs.push(...legs)
      } catch (e) {
        if (e instanceof BasketError && !signedLegs.length) throw e
        if (!signedLegs.length) throw new BasketError(walletWords(e))
        for (const b of groups.slice(gi).flat()) skipped.push({ assetId: b.spec.assetId, reason: walletWords(e) })
        break
      }
    }
    commit(signedLegs)
    return skipped
  }
  commit(built.map((b) => legOf(b, { status: 'sent', signature: '' })))
  for (const [gi, group] of groups.entries()) {
    const ids = group.map((b) => b.spec.assetId)
    try {
      const sigs = await wallet.signAndSendTransactions(
        group.map((b) => txFrom(b.txBase64)),
        0n,
      )
      adoptSignatures(
        orderStore,
        orderId,
        ids.map((assetId, i) => ({ assetId, signature: getBase58Decoder().decode(sigs[i]) })),
      )
    } catch (e) {
      const rest = groups
        .slice(gi + 1)
        .flat()
        .map((b) => b.spec.assetId)
      releaseIntents(orderStore, orderId, rest, 'Not asked: an earlier approval failed')
      for (const id of rest) skipped.push({ assetId: id, reason: 'An earlier approval failed' })
      if (signedNothing(e)) releaseIntents(orderStore, orderId, ids, walletWords(e))
      for (const id of ids) skipped.push({ assetId: id, reason: walletWords(e) })
      if (gi === 0 && signedNothing(e)) throw new BasketError(walletWords(e))
      break
    }
  }
  return skipped
}

export interface BuyResult {
  order: Order
  skipped: Skipped[]
}

let busy = false

async function buildLegs(
  owner: string,
  specs: LegSpec[],
  percent: bigint,
  was: Map<string, string>,
): Promise<{ built: Prepared[]; skipped: Skipped[] }> {
  const built: Prepared[] = []
  const skipped: Skipped[] = []
  for (const spec of specs) {
    try {
      built.push(await prepareLeg(owner, spec, (BigInt(was.get(spec.assetId) ?? '0') * percent) / 100n))
    } catch (e) {
      if (e instanceof SwapVerifyError) throw e
      if (e instanceof LegRefused) skipped.push({ assetId: spec.assetId, reason: e.message })
      else throw e
    }
  }
  return { built, skipped }
}

const lamportsFor = (legs: { feeLamports: number; rentLamports: number }[]) =>
  legs.reduce((s, l) => s + l.feeLamports + l.rentLamports, 0)

function assertCanPay(have: { usdcMicros: number; lamports: number }, micros: number, lamports: number) {
  if (have.usdcMicros < micros)
    throw new BasketError(`You need ${dollars(micros)} USDC and have ${dollars(have.usdcMicros)}.`)
  if (have.lamports < lamports)
    throw new BasketError(
      `You need ${(lamports / 1e9).toFixed(5)} SOL for network fees and account rent and have ${(have.lamports / 1e9).toFixed(5)}.`,
    )
}

// Rebuilds every leg fresh, then asks the wallet. Any verifier refusal aborts the whole buy before anything is signed.
export async function buyBasket(quoted: QuotedBasket, wallet: Wallet): Promise<BuyResult> {
  if (busy) throw new BasketError('A purchase is already running.')
  busy = true
  try {
    if (Date.now() - quoted.at > MAX_QUOTE_AGE_MS) throw new BasketError('This quote is out of date. Get a new one.')
    const week = openWeek(Date.now())
    if (quoted.week !== week) throw new BasketError('This basket belongs to an earlier period. Get a new one.')
    const spend = gate(week)
    if (wallet.account?.address !== quoted.owner)
      throw new BasketError('The connected wallet is not the one this basket was made for.')
    if (quoted.legs.some((l) => spend.never.includes(l.assetId)))
      throw new BasketError('This basket has a company you chose never to buy. Get a new one.')
    assertNothingBought(week)
    const support = await walletSupport(wallet, quoted.owner)
    if (support.mode === 'none')
      throw new BasketError('Your wallet cannot sign transactions for a basket, so it cannot start.')
    const was = new Map(quoted.legs.map((l) => [l.assetId, l.outAmount]))
    const { built, skipped } = await buildLegs(quoted.owner, quoted.legs, MIN_OUT_PERCENT, was)
    if (!built.length)
      throw new BasketError('No leg could be bought right now: ' + skipped.map((s) => s.reason).join('. '))
    assertCanPay(
      await balances(quoted.owner),
      built.reduce((s, b) => s + b.spec.micros, 0),
      lamportsFor(built),
    )
    const order: Order = {
      id: `${week}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      week,
      owner: quoted.owner,
      createdAt: Date.now(),
      legs: [],
    }
    const failed = await signAndRecord(
      wallet,
      support,
      order.id,
      built,
      (legs) => void startOrder(orderStore, { ...order, legs }),
    )
    await broadcast(orderStore, chain, order.id)
    void settleOrder(order.id)
    return { order: getOrders().find((o) => o.id === order.id)!, skipped: [...skipped, ...failed] }
  } finally {
    busy = false
  }
}

// Fresh quote, verify, sign and send for the failed and expired legs of an open basket. A pending or confirmed leg is never offered or rebought.
export async function retryLegs(orderId: string, wallet: Wallet): Promise<BuyResult> {
  if (busy) throw new BasketError('A purchase is already running.')
  busy = true
  try {
    const order = getOrders().find((o) => o.id === orderId)
    if (!order) throw new BasketError('Order not found.')
    if (openWeek(Date.now()) !== order.week) throw new BasketError('This basket is over. Make a new one.')
    const spend = getSpend()
    const block = buyBlock(spend.country)
    if (block) throw new BasketError(block)
    if (wallet.account?.address !== order.owner)
      throw new BasketError('The connected wallet is not the one this basket was made for.')
    const support = await walletSupport(wallet, order.owner)
    if (support.mode === 'none')
      throw new BasketError('Your wallet cannot sign transactions for a basket, so it cannot start.')
    const open = (await retryableLegs(orderStore, chain, orderId)).filter((l) => !spend.never.includes(l.assetId))
    if (!open.length) throw new BasketError('Nothing to retry in this basket.')
    const specs: LegSpec[] = open.map((l) => ({
      assetId: l.assetId,
      kind: l.assetId === INDEX_LEG ? 'index' : 'company',
      name: l.name,
      symbol: l.symbol,
      image: null,
      mint: l.mint,
      decimals: l.decimals,
      multiplier: l.multiplier as number,
      micros: l.micros,
    }))
    if (specs.some((s) => validMultiplier(s.multiplier) === null))
      throw new BasketError('The share size of a token in this basket could not be read.')
    const { built, skipped } = await buildLegs(
      order.owner,
      specs,
      RETRY_MIN_OUT_PERCENT,
      new Map(open.map((l) => [l.assetId, l.outAmount])),
    )
    if (!built.length)
      throw new BasketError('No leg could be bought right now: ' + skipped.map((s) => s.reason).join('. '))
    assertCanPay(
      await balances(order.owner),
      built.reduce((s, b) => s + b.spec.micros, 0),
      lamportsFor(built),
    )
    const failed = await signAndRecord(
      wallet,
      support,
      orderId,
      built,
      (legs) => void restartLegs(orderStore, orderId, legs),
    )
    await broadcast(orderStore, chain, orderId)
    void settleOrder(orderId)
    return { order: getOrders().find((o) => o.id === orderId)!, skipped: [...skipped, ...failed] }
  } finally {
    busy = false
  }
}
