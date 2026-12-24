import {
  address,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getPublicKeyFromAddress,
  getSignatureFromTransaction,
  getTransactionDecoder,
  verifySignature,
  type Address,
  type SignatureBytes,
  type Transaction,
} from '@solana/kit'
import type { useMobileWallet } from '@wallet-ui/react-native-kit'

import { shelfApi, type BasketLeg } from '@/features/shelf/data-access/shelf-api'
import { rawUiAmount, sharesFromRaw, validMultiplier } from '@/features/shelf/util/shares'
import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'

import { chain, getOrders, orderStore, settleOrder } from '../data-access/basket-orders'
import { windowSeconds } from '@/features/sell/util/sell-math'

import { getSpend } from '../data-access/spend-store'
import { buyBlock, dropLegs, INDEX_LEG, openWeek, resolvePlan, type BasketPlan } from './basket'
import {
  addLegs,
  adoptSignatures,
  assertReadable,
  broadcast,
  expireLate,
  recoverWeek,
  releaseIntents,
  restartLegs,
  retryableLegs,
  startOrder,
  OrderError,
  type Order,
  type OrderLeg,
  type OrderStore,
} from './order'
import {
  assertNearReference,
  assertQuoteMatches,
  checkGroundTruth,
  routeMintsOf,
  SimulationFailed,
  SWAP_SLIPPAGE_BPS,
  SwapVerifyError,
  USDC,
  verifyBuySwap,
  withBlockhash,
  type SwapExpectation,
} from './verify-swap'

const JUP = 'https://lite-api.jup.ag/swap/v1'
const WSOL = 'So11111111111111111111111111111111111111112'
const MAX_IMPACT_PCT = 1
// A quote older than this is never signed: the prices behind it have moved.
const MAX_QUOTE_AGE_MS = 120_000
// At buy time a leg must still return at least this share of the amount shown; a retry allows more drift because time has passed.
const MIN_OUT_PERCENT = 98n
const RETRY_MIN_OUT_PERCENT = 95n
// Every call to the network gives up after this long: a stalled connection must never hold the app.
const NET_TIMEOUT_MS = 10_000
// A blockhash lives 150 blocks: the time a person has to approve in the wallet, counted at the quickest block rate measured.
const BLOCKS_VALID = 150
const net = () => ({ abortSignal: AbortSignal.timeout(NET_TIMEOUT_MS) })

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

// Every purchase and sale is for mainnet money: a wallet on any other chain is refused before it is asked anything.
// A wallet that names no chain is read from the chains its account reports, and only a single mainnet entry passes.
export function assertMainnet(wallet: { chain?: string; account?: object | null }) {
  const reported = wallet.chain !== undefined ? [wallet.chain] : ((wallet.account as { chains?: readonly string[] } | null | undefined)?.chains ?? [])
  if (reported.length !== 1 || reported[0] !== 'solana:mainnet')
    throw new BasketError('Your wallet is not on Solana mainnet, so nothing was sent.')
}

const SUPPORT_TTL_MS = 5 * 60_000
const supportCache = new Map<string, { support: Support; at: number }>()

// Reads what the wallet can do, again after five minutes: the user may have switched wallet app or version. Opening the wallet to ask is slow, so the answer is kept meanwhile.
// signTransactions is optional in the wallet spec: a wallet that lacks it signs and sends in one step, and one that lists no features at all can only do that.
// A maximum that is missing or not a positive whole number counts as one transaction per approval.
export async function walletSupport(wallet: Wallet, owner: string): Promise<Support> {
  assertMainnet(wallet)
  const hit = supportCache.get(owner)
  if (hit && Date.now() - hit.at < SUPPORT_TTL_MS) return hit.support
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
  const features = caps.features
  const mode: Support['mode'] = !features
    ? 'sign'
    : features.includes('solana:signTransactions')
      ? 'sign'
      : !features.length ||
          features.includes('solana:signAndSendTransaction') ||
          caps.supports_sign_and_send_transactions
        ? 'signAndSend'
        : 'none'
  const out = { mode, maxPerRequest }
  supportCache.set(owner, { support: out, at: Date.now() })
  return out
}

const approvalsFor = (legs: number, s: Support) => Math.ceil(legs / s.maxPerRequest)

async function jup(path: string, init?: RequestInit): Promise<Response> {
  for (let i = 0; i < 4; i++) {
    const res = await fetch(JUP + path, { ...init, signal: AbortSignal.timeout(NET_TIMEOUT_MS) }).catch(
      (e: unknown) => {
        throw new BasketError(
          e instanceof Error && e.name === 'TimeoutError'
            ? 'Jupiter did not answer in time. Try again.'
            : 'Could not reach Jupiter: ' + message(e),
        )
      },
    )
    if (res.status !== 429) return res
    await sleep(700 * 2 ** i)
  }
  throw new BasketError('Jupiter is busy right now. Try again in a minute.')
}

interface JupQuote {
  inAmount: string
  outAmount: string
  priceImpactPct: string
  routePlan?: { swapInfo?: { inputMint?: string; outputMint?: string } }[]
  [k: string]: unknown
}

// Reference prices older than this are not used: four days covers a long market weekend.
const MAX_REFERENCE_AGE_MS = 4 * 24 * 3_600_000

// Time as the chain keeps it, for when the service sends no Date header. The phone clock is never asked.
async function chainNow(): Promise<number> {
  const slot = await mainnetRpc.getSlot({ commitment: 'confirmed' }).send(net())
  const at = await mainnetRpc.getBlockTime(slot).send(net())
  if (at === null) throw new Error('no block time')
  return Number(at) * 1000
}

// The independent price a leg is held to. A missing price, a missing time or a price older than four days (by the service's clock or the chain's) refuses the leg.
async function referenceOf(s: BasketLeg, servedAt: number | undefined): Promise<number> {
  const who = s.name ?? s.symbol ?? s.id
  if (typeof s.reference !== 'number' || !Number.isFinite(s.reference) || !(s.reference > 0))
    throw new LegRefused('There is no independent price for ' + who + ', so it was not bought')
  const at = Date.parse(s.referenceAt ?? '')
  if (!Number.isFinite(at)) throw new LegRefused('The independent price for ' + who + ' has no date, so it was not bought')
  const now = servedAt ?? (await chainNow().catch(() => {
    throw new LegRefused('Could not read the time to check the price of ' + who + ', so it was not bought')
  }))
  if (now - at > MAX_REFERENCE_AGE_MS)
    throw new LegRefused('The independent price for ' + who + ' is more than 4 days old, so it was not bought')
  return s.reference
}

async function jupQuote(inputMint: string, outputMint: string, amount: bigint): Promise<JupQuote> {
  const res = await jup(
    `/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=${SWAP_SLIPPAGE_BPS}&restrictIntermediateTokens=true`,
  )
  const body = await res.json().catch(() => null)
  if (!res.ok || !body?.outAmount) throw new LegRefused(body?.error || 'No route for this token right now')
  assertQuoteMatches(body, { inputMint, outputMint, amount })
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
  // What the static check needs to run again on the same swap once the blockhash has been replaced.
  expect: Omit<SwapExpectation, 'txBase64' | 'rpc'>
}

// Quote, build, verify and dry-run one buy. Anything the verifier refuses throws SwapVerifyError; anything else that stops only this leg throws LegRefused.
// The static check and the simulated balances both have to agree before a leg is offered; rent and fee come from that simulation.
async function prepareLeg(
  owner: string,
  spec: LegSpec,
  reference: number | null | undefined,
  minOut?: bigint,
): Promise<Prepared> {
  const q = await jupQuote(USDC, spec.mint, BigInt(spec.micros))
  const impact = Number(q.priceImpactPct) * 100
  if (!Number.isFinite(impact)) throw new LegRefused('The price impact of this leg is unknown')
  if (impact > MAX_IMPACT_PCT)
    throw new LegRefused(
      `Buying ${dollars(spec.micros)} would move the price ${impact.toFixed(2)}%, over the ${MAX_IMPACT_PCT}% limit`,
    )
  if (minOut !== undefined && BigInt(q.outAmount) < minOut)
    throw new LegRefused('The price moved since you looked. Get a new quote.')
  const shares = sharesFromRaw(rawUiAmount(q.outAmount, spec.decimals), spec.multiplier)
  if (shares === null) throw new LegRefused('The share size of ' + spec.name + ' could not be read')
  try {
    assertNearReference(spec.micros / 1e6 / shares, reference)
  } catch (e) {
    throw new LegRefused(message(e))
  }
  const swap = await jupSwap(q, owner)
  const expect = { owner, outMint: spec.mint, micros: spec.micros, outAmount: q.outAmount, routeMints: routeMintsOf(q) }
  const verified = await verifyBuySwap({ ...expect, txBase64: swap.swapTransaction, rpc: mainnetRpc })
  const truth = await checkGroundTruth({ ...expect, txBase64: swap.swapTransaction, rpc: mainnetRpc }, verified).catch(
    (e: unknown) => {
      throw e instanceof SimulationFailed ? new LegRefused(e.message) : e
    },
  )
  return {
    spec,
    outAmount: q.outAmount,
    priceImpactPct: impact,
    txBase64: swap.swapTransaction,
    lastValidBlockHeight: swap.lastValidBlockHeight,
    feeLamports: Number(truth.fee),
    rentLamports: Number(truth.rent),
    newAccounts: truth.newAccounts,
    expect,
  }
}

const txFrom = (b64: string): Transaction => getTransactionDecoder().decode(getBase64Encoder().encode(b64))

async function balances(owner: string) {
  const [sol, tokens] = await Promise.all([
    mainnetRpc.getBalance(owner as Address, { commitment: 'confirmed' }).send(net()),
    mainnetRpc
      .getTokenAccountsByOwner(
        owner as Address,
        { mint: USDC as Address },
        { encoding: 'jsonParsed', commitment: 'confirmed' },
      )
      .send(net()),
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
  // The independent price per share this leg was checked against, kept so the buy checks the rebuilt swap against the same one.
  reference: number | null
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

// Before a basket is quoted or bought, every unfinished leg of this period is looked at again: a purchase that landed late is found, and an unreadable network refuses.
async function recheck(owner: string, week: string) {
  await recoverWeek(orderStore, chain, owner, week).catch((e: unknown) => {
    throw e instanceof OrderError ? new BasketError(e.message) : e
  })
}

const HELD = 'This basket is already bought or in progress. Retry failed legs from its order.'

// A company that an order of this period holds in any state is never quoted or bought again: failed legs are retried, not requoted.
function heldIn(week: string): Set<string> {
  try {
    assertReadable(orderStore)
  } catch (e) {
    throw new BasketError(message(e))
  }
  return new Set(getOrders().filter((o) => o.week === week).flatMap((o) => o.legs.map((l) => l.assetId)))
}

// What no order holds stays open: a company whose approval never opened before the app died can still be bought this period.
function openPart(plan: BasketPlan, week: string): BasketPlan {
  const held = heldIn(week)
  const open = {
    ...plan,
    legs: plan.legs.filter((l) => !held.has(l.assetId)),
    indexMicros: held.has(INDEX_LEG) ? 0 : plan.indexMicros,
  }
  if (!open.legs.length && !open.indexMicros) throw new BasketError(HELD)
  return open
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
  if (plan.week !== week) throw new BasketError('This basket was planned for an earlier period. Plan it again.')
  const spend = gate(week)
  await recheck(owner, week)
  const open = openPart(plan, week)
  const support = await walletSupport(wallet, owner)
  if (support.mode === 'none')
    throw new BasketError('Your wallet cannot sign transactions for a basket, so it cannot start.')

  const names = new Map<string, string>()
  const server = new Map<string, BasketLeg>()
  const prepared = new Map<string, Prepared>()
  const references = new Map<string, number>()
  const dropped: QuotedBasket['dropped'] = []

  const never = open.legs.map((l) => l.assetId).filter((id) => spend.never.includes(id))
  for (const id of never) dropped.push({ assetId: id, name: id, reason: 'You chose never to buy this company' })
  const start = never.length ? dropLegs(open, never) : open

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
            if (!prepared.has(key)) {
              const reference = await referenceOf(s, res.servedAt)
              prepared.set(key, await prepareLeg(owner, spec, reference))
              references.set(id, reference)
            }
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
      reference: references.get(id)!,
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
  // The chain slot the blockhash was read at: the wallet's history is searched back to here.
  startSlot?: number
}

export interface Skipped {
  assetId: string
  reason: string
}

// How long the people have to approve: every transaction in an approval carries a blockhash read just before the wallet opened.
export interface ApprovalWindow {
  assetIds: string[]
  expiresAt: number
  secondsLeft: number
}

export interface SignOptions {
  // Runs just before each approval opens the wallet: sets a fresh blockhash and runs the static check on the final bytes.
  refresh?: (group: BuiltLeg[]) => Promise<BuiltLeg[]>
  onWindow?: (window: ApprovalWindow) => void
  // Legs that never reached the wallet and are saved with the order as failed, each with its reason.
  also?: OrderLeg[]
  // Sign mode only: runs after each approval is saved, to send what was signed.
  afterGroup?: () => Promise<void>
}

// MWA answers in which the wallet itself says it signed nothing: declined, not authorized, bad payloads, too many payloads, method missing, no wallet.
// "Not submitted" (-4), a closed session, Back, a timeout and an unclear error are not on this list: the wallet may have sent.
const NOT_SIGNED_CODES = new Set<unknown>([-1, -2, -3, -5, -32601, 'ERROR_WALLET_NOT_FOUND'])
const code = (e: unknown) => (e as { code?: unknown })?.code
export const signedNothing = (e: unknown) => NOT_SIGNED_CODES.has(code(e))

// Any way the person left the wallet: also session cancelled or never opened. Read from the error code as well as its text. Only a wallet that signs and does not send can treat these as "nothing was sent".
const LEFT_WALLET = ['ERROR_ASSOCIATION_CANCELLED', 'Local association cancelled by user', 'Timed out waiting for local association to be ready']
export const leftWallet = (e: unknown) =>
  signedNothing(e) || LEFT_WALLET.some((w) => message(e).includes(w) || String(code(e) ?? '').includes(w))

// signOnly: the wallet signs and the app sends, so leaving the wallet in any way means nothing was sent.
export const walletWords = (e: unknown, signOnly = false) =>
  (signOnly ? leftWallet(e) : signedNothing(e))
    ? 'Nothing was signed in your wallet.'
    : 'Your wallet stopped before confirming: ' + message(e)
const refusedBeforeWallet = (e: unknown) => e instanceof BasketError || e instanceof SwapVerifyError

export function legOf(b: BuiltLeg, over: Partial<OrderLeg>): OrderLeg {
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
    inMint: USDC,
    inAmount: String(b.spec.micros),
    startSlot: b.startSlot,
    status: 'signed',
    misses: 0,
    attempt: 0,
    prevSignatures: [],
    error: null,
    startedAt: Date.now(),
    updatedAt: Date.now(),
    ...over,
  }
}

// A leg that never got a signature, kept on its order with the reason it stopped.
const stoppedLeg = (b: BuiltLeg, reason: string) =>
  legOf(b, { status: 'failed', signature: '', tx: '', lastValidBlockHeight: 0, error: reason })

const sameBytes = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  a.length === b.length && Array.from(a).every((x, i) => x === b[i])

const chunks = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n))

function announce(onWindow: SignOptions['onWindow'], group: BuiltLeg[]) {
  const secondsLeft = windowSeconds(BLOCKS_VALID)
  onWindow?.({ assetIds: group.map((b) => b.spec.assetId), secondsLeft, expiresAt: Date.now() + secondsLeft * 1000 })
}

// Each returned signature is checked against the transaction it signed, so a wallet that answers in another order cannot swap two purchases.
// A signature that matches no transaction the app built (the wallet changed it before sending) is given to no leg: those legs stay unknown and are found again from the wallet's history by what they did.
async function matchSignatures(
  owner: string | undefined,
  group: BuiltLeg[],
  sigs: Uint8Array[],
): Promise<{ assetId: string; signature: string }[]> {
  const b58 = (s: Uint8Array) => getBase58Decoder().decode(s)
  const found: { assetId: string; signature: string }[] = []
  try {
    const key = await getPublicKeyFromAddress(address(owner as string))
    const used = new Set<number>()
    for (const b of group) {
      const { messageBytes } = txFrom(b.txBase64)
      for (let i = 0; i < sigs.length; i++) {
        if (used.has(i) || !(await verifySignature(key, sigs[i] as SignatureBytes, messageBytes))) continue
        used.add(i)
        found.push({ assetId: b.spec.assetId, signature: b58(sigs[i]) })
        break
      }
    }
  } catch {
    // No signature check is possible here: no leg is given a signature, and the wallet's history decides.
  }
  return found
}

// The shared money step, for buys and sells. commit writes the legs to the order store; nothing is broadcast here.
// sign mode: sign everything, check the wallet changed nothing, then commit the signed legs. A later request that fails keeps the earlier signed legs and records the rest as failed with the reason.
// signAndSend mode: commit intent legs first (the signature is unknown until the wallet has sent), then adopt each signature; a wallet that reports it signed nothing releases its legs.
export async function signAndRecord(
  wallet: Wallet,
  support: Support,
  orderId: string,
  built: BuiltLeg[],
  commit: (legs: OrderLeg[]) => void,
  store: OrderStore,
  opts: SignOptions = {},
): Promise<Skipped[]> {
  const skipped: Skipped[] = []
  const also = opts.also ?? []
  const stopped = (assetId: string, reason: string) =>
    stoppedLeg(
      built.find((b) => b.spec.assetId === assetId)!,
      reason,
    )
  const groups = chunks(built, support.maxPerRequest)
  if (support.mode === 'sign') {
    let first = true
    const save = (legs: OrderLeg[]) => {
      commit(first ? [...legs, ...also] : legs)
      first = false
    }
    for (const [gi, group0] of groups.entries()) {
      try {
        const group = opts.refresh ? await opts.refresh(group0) : group0
        announce(opts.onWindow, group)
        const txs = group.map((b) => txFrom(b.txBase64))
        const signed = await wallet.signTransactions(txs)
        if (signed.length !== txs.length)
          throw new BasketError(
            'Your wallet signed ' + signed.length + ' of ' + txs.length + ' transactions, so nothing was sent.',
          )
        const legs = group.map((b, i) => {
          if (!sameBytes(signed[i].messageBytes, txs[i].messageBytes))
            throw new BasketError('Your wallet changed a transaction, so nothing was sent.')
          return legOf(b, {
            signature: getSignatureFromTransaction(signed[i]),
            tx: getBase64EncodedWireTransaction(signed[i]),
          })
        })
        // Each approval is saved and sent before the next one opens, so a slow later approval cannot run out the time of an earlier one.
        save(legs)
        await opts.afterGroup?.()
      } catch (e) {
        if (first) {
          if (refusedBeforeWallet(e)) throw e
          throw new BasketError(walletWords(e, true))
        }
        const why = refusedBeforeWallet(e) ? message(e) : walletWords(e, true)
        const rest = groups.slice(gi).flat()
        for (const b of rest) skipped.push({ assetId: b.spec.assetId, reason: why })
        commit(rest.map((b) => stopped(b.spec.assetId, why)))
        break
      }
    }
    return skipped
  }
  commit([...built.map((b) => legOf(b, { status: 'sent', signature: '', walletSent: true })), ...also])
  for (const [gi, group0] of groups.entries()) {
    const ids = group0.map((b) => b.spec.assetId)
    try {
      const group = opts.refresh ? await opts.refresh(group0) : group0
      announce(opts.onWindow, group)
      const sigs = await wallet.signAndSendTransactions(
        group.map((b) => txFrom(b.txBase64)),
        0n,
      )
      const matched = await matchSignatures(wallet.account?.address, group, sigs)
      try {
        adoptSignatures(store, orderId, matched)
      } catch {
        // The wallet sent these. The legs stay unknown and are found again from the wallet's history.
      }
      const known = new Set(matched.map((m) => m.assetId))
      for (const id of ids)
        if (!known.has(id))
          skipped.push({ assetId: id, reason: 'Your wallet did not say if this was sent. Check your wallet.' })
    } catch (e) {
      const rest = groups
        .slice(gi + 1)
        .flat()
        .map((b) => b.spec.assetId)
      releaseIntents(store, orderId, rest, 'Not asked: an earlier approval failed')
      for (const id of rest) skipped.push({ assetId: id, reason: 'An earlier approval failed' })
      const nothing = refusedBeforeWallet(e) || signedNothing(e)
      const why = refusedBeforeWallet(e) ? message(e) : walletWords(e)
      if (nothing) releaseIntents(store, orderId, ids, why)
      for (const id of ids) skipped.push({ assetId: id, reason: why })
      if (gi === 0 && nothing) throw refusedBeforeWallet(e) ? e : new BasketError(why)
      break
    }
  }
  return skipped
}

export interface BuyResult {
  order: Order
  skipped: Skipped[]
  // True only when every leg of the order is confirmed on chain. Sending a basket is not buying it.
  complete: boolean
}

let busy = false

async function buildLegs(
  owner: string,
  specs: LegSpec[],
  percent: bigint,
  was: Map<string, string>,
  refs: Map<string, number | null>,
): Promise<{ built: Prepared[]; skipped: Skipped[] }> {
  const built: Prepared[] = []
  const skipped: Skipped[] = []
  for (const spec of specs) {
    try {
      built.push(
        await prepareLeg(owner, spec, refs.get(spec.assetId), (BigInt(was.get(spec.assetId) ?? '0') * percent) / 100n),
      )
    } catch (e) {
      if (e instanceof LegRefused || e instanceof SwapVerifyError) skipped.push({ assetId: spec.assetId, reason: e.message })
      else throw e
    }
  }
  return { built, skipped }
}

// One fresh confirmed blockhash for every leg of an approval, set right before the wallet opens, and the static check run again on the final bytes.
async function freshen(group: BuiltLeg[], expects: Map<string, Prepared['expect']>): Promise<BuiltLeg[]> {
  const read = await mainnetRpc
    .getLatestBlockhash({ commitment: 'confirmed' })
    .send(net())
    .catch(() => {
      throw new BasketError('Could not read the network to set a time limit on your approval, so nothing was signed.')
    })
  const latest = read.value
  return Promise.all(
    group.map(async (b) => {
      const expect = expects.get(b.spec.assetId)
      if (!expect) throw new BasketError('A leg lost its checks, so nothing was signed.')
      const txBase64 = withBlockhash(b.txBase64, latest.blockhash)
      await verifyBuySwap({ ...expect, txBase64, rpc: mainnetRpc })
      return { ...b, txBase64, lastValidBlockHeight: Number(latest.lastValidBlockHeight), startSlot: Number(read.context.slot) }
    }),
  )
}

// After the wallet: a signed leg whose time ran out is recorded expired and not sent, the rest go to the network, and one loop settles them.
// Nothing here may throw: the legs are saved, so a failure now cannot undo them.
async function sendSigned(orderId: string) {
  try {
    expireLate(orderStore, orderId, Number(await mainnetRpc.getBlockHeight({ commitment: 'confirmed' }).send(net())))
  } catch {
    // The height could not be read: the legs are sent anyway, and the network refuses an old blockhash.
  }
  await broadcast(orderStore, chain, orderId).catch(() => undefined)
}

// sent: the legs were already sent one approval at a time.
async function afterSigning(orderId: string, ids: string[], skipped: Skipped[], sent: boolean): Promise<BuyResult> {
  if (!sent) await sendSigned(orderId)
  void settleOrder(orderId).catch(() => undefined)
  const order = getOrders().find((o) => o.id === orderId)!
  const late = order.legs.filter((l) => ids.includes(l.assetId) && l.status === 'expired' && l.error)
  return {
    order,
    skipped: [...skipped, ...late.map((l) => ({ assetId: l.assetId, reason: l.error! }))],
    complete: order.legs.every((l) => l.status === 'confirmed'),
  }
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
// A leg that cannot be bought now stays on the order as a failed leg with its reason.
export async function buyBasket(
  quoted: QuotedBasket,
  wallet: Wallet,
  opts: { onWindow?: (window: ApprovalWindow) => void } = {},
): Promise<BuyResult> {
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
    await recheck(quoted.owner, week)
    const held = heldIn(week)
    if (quoted.legs.some((l) => held.has(l.assetId))) throw new BasketError(HELD)
    const support = await walletSupport(wallet, quoted.owner)
    if (support.mode === 'none')
      throw new BasketError('Your wallet cannot sign transactions for a basket, so it cannot start.')
    const was = new Map(quoted.legs.map((l) => [l.assetId, l.outAmount]))
    const refs = new Map(quoted.legs.map((l) => [l.assetId, l.reference]))
    const { built, skipped } = await buildLegs(quoted.owner, quoted.legs, MIN_OUT_PERCENT, was, refs)
    if (!built.length)
      throw new BasketError('No leg could be bought right now: ' + skipped.map((s) => s.reason).join('. '))
    // Fees and rent may grow by a fifth over what was approved on the review screen, no more.
    const approved = quoted.legs
      .filter((l) => built.some((b) => b.spec.assetId === l.assetId))
      .reduce((s, l) => s + l.feeLamports + l.rentLamports, 0)
    if (lamportsFor(built) * 5 > approved * 6)
      throw new BasketError('Network fees and account rent are now higher than the basket you approved. Get a new quote.')
    assertCanPay(
      await balances(quoted.owner),
      built.reduce((s, b) => s + b.spec.micros, 0),
      lamportsFor(built),
    )
    // A company that no order held yet joins this period's order, so a basket is one order whatever the app lived through.
    const earlier = getOrders()
      .filter((o) => o.week === week && o.owner === quoted.owner)
      .sort((a, b) => b.createdAt - a.createdAt)[0]
    const order: Order = earlier ?? {
      id: `${week}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      week,
      owner: quoted.owner,
      createdAt: Date.now(),
      legs: [],
    }
    const expects = new Map(built.map((b) => [b.spec.assetId, b.expect]))
    const refused = skipped.map((s) =>
      stoppedLeg(
        {
          spec: quoted.legs.find((l) => l.assetId === s.assetId)!,
          outAmount: was.get(s.assetId)!,
          txBase64: '',
          lastValidBlockHeight: 0,
        },
        s.reason,
      ),
    )
    let started = !!earlier
    const failed = await signAndRecord(
      wallet,
      support,
      order.id,
      built,
      (legs) => {
        if (started) addLegs(orderStore, order.id, legs)
        else startOrder(orderStore, { ...order, legs })
        started = true
      },
      orderStore,
      {
        refresh: (group) => freshen(group, expects),
        onWindow: opts.onWindow,
        also: refused,
        afterGroup: () => sendSigned(order.id),
      },
    )
    return await afterSigning(
      order.id,
      built.map((b) => b.spec.assetId),
      [...skipped, ...failed],
      support.mode === 'sign',
    )
  } finally {
    busy = false
  }
}

// Fresh quote, verify, sign and send for the failed and expired legs of an open basket. The chain is read first: a leg that may still land is never offered, and an unreadable chain refuses.
export async function retryLegs(
  orderId: string,
  wallet: Wallet,
  opts: { onWindow?: (window: ApprovalWindow) => void } = {},
): Promise<BuyResult> {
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
    const open = (
      await retryableLegs(orderStore, chain, orderId).catch((e: unknown) => {
        throw e instanceof OrderError ? new BasketError(e.message) : e
      })
    ).filter((l) => !spend.never.includes(l.assetId))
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
    const refs = await referencesFor(specs)
    const { built, skipped } = await buildLegs(
      order.owner,
      specs,
      RETRY_MIN_OUT_PERCENT,
      new Map(open.map((l) => [l.assetId, l.outAmount])),
      refs,
    )
    if (!built.length)
      throw new BasketError('No leg could be bought right now: ' + skipped.map((s) => s.reason).join('. '))
    assertCanPay(
      await balances(order.owner),
      built.reduce((s, b) => s + b.spec.micros, 0),
      lamportsFor(built),
    )
    const expects = new Map(built.map((b) => [b.spec.assetId, b.expect]))
    const failed = await signAndRecord(
      wallet,
      support,
      orderId,
      built,
      (legs) => void restartLegs(orderStore, orderId, legs),
      orderStore,
      { refresh: (group) => freshen(group, expects), onWindow: opts.onWindow, afterGroup: () => sendSigned(orderId) },
    )
    return await afterSigning(
      orderId,
      built.map((b) => b.spec.assetId),
      [...skipped, ...failed],
      support.mode === 'sign',
    )
  } finally {
    busy = false
  }
}

// The independent price per share for each leg of a retry, read again from the service: a missing price refuses that leg.
async function referencesFor(specs: LegSpec[]): Promise<Map<string, number | null>> {
  const companies = specs.filter((s) => s.assetId !== INDEX_LEG)
  const index = specs.find((s) => s.assetId === INDEX_LEG)
  const res = await shelfApi
    .basket(
      companies.map((s) => s.assetId),
      companies.map((s) => s.micros),
      index?.micros,
    )
    .catch(() => {
      throw new BasketError('Could not check current prices, so nothing was bought.')
    })
  const out = new Map<string, number | null>()
  for (const l of res.legs) out.set(l.id, await referenceOf(l, res.servedAt).catch(() => null))
  if (index) out.set(INDEX_LEG, res.index ? await referenceOf(res.index, res.servedAt).catch(() => null) : null)
  return out
}
