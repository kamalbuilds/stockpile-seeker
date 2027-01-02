import { ed25519 } from '@noble/curves/ed25519.js'
import {
  address,
  getAddressEncoder,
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

import { shelfApi, type BasketLeg, type BasketQuote } from '@/features/shelf/data-access/shelf-api'
import { assertCountryAllowed } from '@/features/shelf/util/buy'
import { assertKnownMint } from '@/features/shelf/util/known-mint'
import { rawUiAmount, sharesFromRaw, validMultiplier } from '@/features/shelf/util/shares'
import { friendlyError } from '@/features/shell/util/friendly-error'
import { sentences } from '@/features/shell/util/sentences'
import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'

import { chain, getOrders, orderStore, settleOrder } from '../data-access/basket-orders'
import { judgeQuote, windowSeconds } from '@/features/sell/util/sell-math'

import { getSpend } from '../data-access/spend-store'
import { assemble, askJupiter, JupiterBusy, JupiterDown, type JupBuild } from './jupiter'
import { buyBlock, dropLegs, INDEX_LEG, INDEX_NAME, openWeek, plannedMicros, resolvePlan, type BasketPlan } from './basket'
import {
  adoptSignatures,
  assertReadable,
  broadcast,
  dropOrder,
  expireLate,
  fillLegs,
  recoverWeek,
  releaseIntents,
  restartLegs,
  retryableLegs,
  startOrder,
  mintMayChange,
  TOKEN_MOVED,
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
  SwapVerifyError,
  USDC,
  verifyBuySwap,
  withBlockhash,
  type SwapExpectation,
} from './verify-swap'

export const MAX_IMPACT_PCT = 1
// A quote older than this is never signed: the prices behind it have moved.
export const MAX_QUOTE_AGE_MS = 120_000
// Every call to the network gives up after this long: a stalled connection must never hold the app.
const NET_TIMEOUT_MS = 10_000
// A blockhash lives 150 blocks: the time a person has to approve in the wallet, counted at the quickest block rate measured.
export const BLOCKS_VALID = 150
const net = () => ({ abortSignal: AbortSignal.timeout(NET_TIMEOUT_MS) })

export type Wallet = ReturnType<typeof useMobileWallet>

// A plain-language reason shown to the user.
export class BasketError extends Error {}
// One leg cannot be bought right now. The others may still go ahead.
export class LegRefused extends BasketError {}

// Fee plus rent rose more than a fifth past what the person approved: the screen answers with a new review. Basket, single buy and sale all throw this code.
export const FEES_ROSE = 'fees-rose'
export class FeeRise extends BasketError {
  readonly code = FEES_ROSE
}
export const isFeeRise = (e: unknown) => (e as { code?: unknown } | null)?.code === FEES_ROSE
// An approved cost that is missing, zero or not a number approves nothing, so it never passes.
// A rise under 0.0001 SOL is network noise on a small fee and never counts.
const FEE_RISE_FLOOR_LAMPORTS = 100_000
export const feesRoseOver = (approved: number, now: number) =>
  !(approved > 0) || !Number.isFinite(now) || (now * 5 > approved * 6 && now - approved > FEE_RISE_FLOOR_LAMPORTS)

// A review is stale when older than maxAge, and also when stamped more than five seconds ahead of the phone clock: the clock was set back since, so its age cannot be known. A missing or unreadable stamp is stale.
export const MAX_QUOTE_AHEAD_MS = 5_000
export const quoteStale = (at: number | undefined, maxAge = MAX_QUOTE_AGE_MS) => {
  const age = Date.now() - (at ?? NaN)
  return !(age <= maxAge && age >= -MAX_QUOTE_AHEAD_MS)
}

// Wrapped SOL the wallet already held turns into plain SOL only after the person has seen the amount and agreed, and only up to that amount: more wrapped SOL that arrived since the review needs a new review.
export function assertUnwrapAgreed(
  unwrapsLamports: number,
  agreed: boolean | undefined,
  approvedLamports: number,
  Refuse: new (message: string) => Error = BasketError,
) {
  if (unwrapsLamports > 0 && !agreed)
    throw new Refuse(
      'This purchase would turn ' + unwrapsLamports / 1e9 + ' SOL of wrapped SOL in your wallet into plain SOL. Review it and agree first.',
    )
  if (unwrapsLamports > approvedLamports)
    throw new Refuse(
      'This purchase would now turn ' + unwrapsLamports / 1e9 + ' SOL of wrapped SOL in your wallet into plain SOL, more than the ' + approvedLamports / 1e9 + ' SOL you agreed to. Review it again.',
    )
}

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
// Opening a locked wallet takes as long as the person needs to unlock it, so the question waits a minute. A wallet that never answers still does not hold the app, and an answer that comes after the wait is kept for the next try, unless a newer answer for the same address is already kept.
const SUPPORT_ANSWER_MS = 60_000
const supportCache = new Map<string, { support: Support; at: number }>()

// Reads what the wallet can do, again after five minutes: the user may have switched wallet app or version. Opening the wallet to ask is slow, so the answer is kept meanwhile.
// signTransactions is optional in the wallet spec: a wallet that lacks it signs and sends in one step, and one that lists no features at all can only do that.
// A maximum that is missing or not a positive whole number counts as one transaction per approval.
export async function walletSupport(wallet: Wallet, owner: string): Promise<Support> {
  assertMainnet(wallet)
  const hit = supportCache.get(owner)
  if (hit && Date.now() - hit.at < SUPPORT_TTL_MS) return hit.support
  const got: { support?: Support } = {}
  const asked = Date.now()
  try {
    await within(
      wallet.connectAnd(async (w) => {
        const caps = await (w as unknown as { getCapabilities(): Promise<Capabilities> }).getCapabilities()
        if (!caps) return
        got.support = supportOf(caps)
        // An answer that comes after a newer one for the same address (another wallet app, asked since) is only this call's own.
        if ((supportCache.get(owner)?.at ?? -Infinity) < asked) supportCache.set(owner, { support: got.support, at: Date.now() })
      }),
      SUPPORT_ANSWER_MS,
      () => new BasketError('Your wallet did not answer. Open it and try again.'),
    )
  } catch (e) {
    const plain = friendlyError(e)
    throw new BasketError(plain === message(e) ? 'Could not read what your wallet supports: ' + plain : plain)
  }
  if (!got.support) throw new BasketError('Your wallet did not say what it supports, so the basket cannot start.')
  return got.support
}

function supportOf(caps: Capabilities): Support {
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
  return { mode, maxPerRequest }
}

const approvalsFor = (legs: number, s: Support) => Math.ceil(legs / s.maxPerRequest)

// Reference prices older than this are not used: four days covers a long market weekend.
const MAX_REFERENCE_AGE_MS = 4 * 24 * 3_600_000

// A price stamped further ahead than this is not a clock difference, it is a wrong stamp.
export const MAX_FUTURE_MS = 5 * 60_000

// Time as the chain keeps it, for when the service sends no Date header. The phone clock is never asked.
export async function chainNow(): Promise<number> {
  const slot = await mainnetRpc.getSlot({ commitment: 'confirmed' }).send(net())
  const at = await mainnetRpc.getBlockTime(slot).send(net())
  if (at === null) throw new Error('no block time')
  return Number(at) * 1000
}

// The independent price a leg is held to. A missing price, a missing time, a price older than four days (by the service's clock or the chain's) or one dated more than five minutes ahead refuses the leg.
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
  if (at - now > MAX_FUTURE_MS)
    throw new LegRefused('The independent price for ' + who + ' is dated in the future, so it was not bought')
  return s.reference
}

// One call: the price and the swap itself. Jupiter not answering (JupiterDown, JupiterBusy) passes through as it is: it says nothing about the token, so no leg is dropped for it.
async function jupBuild(inputMint: string, outputMint: string, amount: bigint, taker: string): Promise<JupBuild> {
  const { status, body } = await askJupiter({ amount, inputMint, outputMint, taker })
  const b = body as (JupBuild & { error?: string }) | null
  const verdict = judgeQuote(status, b)
  if (verdict === 'no-route') throw new NoRoute('No route for this token right now')
  if (!b || verdict !== 'ok') throw new LegRefused(b?.error || 'Jupiter refused this quote')
  assertQuoteMatches(b, { inputMint, outputMint, amount })
  return b
}
class NoRoute extends LegRefused {}
// The network says this exact swap fails. The pool has moved on since it was built.
class WouldFail extends LegRefused {}

// The way out has to exist: selling what a purchase gets straight back to USDC may cost at most 2%.
const MAX_ROUND_TRIP_PCT = 2
const lossy = (lossPct: number) => `Selling this straight back would lose ${lossPct.toFixed(1)}%, over the ${MAX_ROUND_TRIP_PCT}% limit, so it is not offered.`
export async function assertWayBack(mint: string, rawAmount: string, micros: number, taker: string): Promise<number> {
  const back = await jupBuild(mint, USDC, BigInt(rawAmount), taker).catch((e: unknown) => {
    throw e instanceof NoRoute ? new LegRefused('There is no route to sell this stock back right now, so it is not offered.') : e
  })
  const lossPct = ((micros - Number(back.outAmount)) / micros) * 100
  if (!(lossPct <= MAX_ROUND_TRIP_PCT)) throw new LegRefused(lossy(lossPct))
  return lossPct
}

// Which leg is being checked, for the screens: a full basket takes some seconds.
export interface LegProgress {
  name: string
  n: number
  of: number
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
  // The service's name for the token's issuer, asked about again right before the wallet opens.
  issuer?: string
}

// The swap a review was made from. It is what the wallet is asked to sign: nothing is priced again after the review.
interface Reviewed {
  txBase64: string
  routeMints: string[]
  // The least the signed bytes allow the swap to pay, in raw token units, read from those bytes.
  minOut: string
  // When Jupiter's answer arrived.
  at: number
}

interface Prepared extends Reviewed {
  spec: LegSpec
  outAmount: string
  priceImpactPct: number
  feeLamports: number
  rentLamports: number
  newAccounts: number
  unwrapsLamports: number
  // Percent lost by selling straight back.
  roundTripPct: number | null
  // What the static check needs to run again on the same swap once the blockhash has been replaced.
  expect: Omit<SwapExpectation, 'txBase64' | 'rpc'>
}

type Leg = LegSpec & Pick<Reviewed, 'txBase64' | 'routeMints' | 'at'> & { outAmount: string; priceImpactPct: number; roundTripPct: number | null; reference: number | null | undefined }

// Proves one swap, when it is reviewed and again just before the wallet: the known token, the price, the bytes, then the simulated balances. Rent and fee come from that simulation.
// Anything the verifier refuses throws SwapVerifyError; anything else that stops only this leg throws LegRefused.
async function proveLeg(owner: string, leg: Leg): Promise<Prepared> {
  const { at, outAmount, priceImpactPct, reference, roundTripPct, routeMints, txBase64, ...spec } = leg
  if (!(priceImpactPct <= MAX_IMPACT_PCT))
    throw new LegRefused(
      Number.isFinite(priceImpactPct)
        ? `Buying ${dollars(spec.micros)} would move the price ${priceImpactPct.toFixed(2)}%, over the ${MAX_IMPACT_PCT}% limit`
        : 'The price impact of this leg is unknown',
    )
  const shares = sharesFromRaw(rawUiAmount(outAmount, spec.decimals), spec.multiplier)
  if (shares === null) throw new LegRefused('The share size of ' + spec.name + ' could not be read')
  assertKnown(spec)
  try {
    assertNearReference(spec.micros / 1e6 / shares, reference)
  } catch (e) {
    throw new LegRefused(message(e))
  }
  const expect = { owner, outMint: spec.mint, micros: spec.micros, outAmount, routeMints }
  const verified = await verifyBuySwap({ ...expect, txBase64, rpc: mainnetRpc })
  const truth = await checkGroundTruth({ ...expect, txBase64, rpc: mainnetRpc }, verified).catch((e: unknown) => {
    throw e instanceof SimulationFailed ? new WouldFail(e.message) : e
  })
  return {
    at,
    expect,
    feeLamports: Number(truth.fee),
    minOut: String(verified.minOut),
    newAccounts: truth.newAccounts,
    outAmount,
    priceImpactPct,
    rentLamports: Number(truth.rent),
    roundTripPct,
    routeMints,
    spec,
    txBase64,
    unwrapsLamports: Number(truth.unwrapped),
  }
}

// Prices, builds and proves one buy for a review. trip is the way back our service measured at this size or a larger one; without it the app measures it.
async function prepareLeg(owner: string, spec: LegSpec, reference: number | null | undefined, trip: number | null | undefined): Promise<Prepared> {
  assertKnown(spec)
  if (typeof trip === 'number' && trip > MAX_ROUND_TRIP_PCT) throw new LegRefused(lossy(trip))
  const once = async () => {
    const q = await jupBuild(USDC, spec.mint, BigInt(spec.micros), owner)
    return proveLeg(owner, {
      ...spec,
      at: Date.now(),
      outAmount: q.outAmount,
      priceImpactPct: Number(q.priceImpactPct) * 100,
      reference,
      roundTripPct: null,
      routeMints: routeMintsOf(q),
      txBase64: assemble(q, owner).txBase64,
    })
  }
  // One new quote settles most swaps that fail within seconds of being built. Nothing has been shown yet.
  const leg = await once().catch((e: unknown) => {
    if (e instanceof WouldFail) return once()
    throw e
  })
  return { ...leg, roundTripPct: typeof trip === 'number' && Number.isFinite(trip) ? trip : await assertWayBack(spec.mint, leg.outAmount, spec.micros, owner) }
}

function assertKnown(spec: LegSpec) {
  try {
    assertKnownMint(spec.assetId, spec.issuer, spec.mint)
  } catch (e) {
    throw new LegRefused(message(e))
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

export interface QuotedLeg extends LegSpec, Reviewed {
  outAmount: string
  // The least the swap may pay, in shares: the number the screen calls "at least".
  minShares: number
  // The independent price per share this leg was checked against, kept so the buy checks the rebuilt swap against the same one.
  reference: number | null
  shares: number
  priceImpactPct: number
  roundTripPct: number | null
  feeLamports: number
  rentLamports: number
  newAccounts: number
  unwrapsLamports: number
  // A retry that buys today's token of the company instead of the one the first try bought: the review says so.
  mintChanged?: boolean
  previousMint?: string
}

export interface BasketCost {
  feeLamports: number
  rentLamports: number
  totalLamports: number
  // In dollars, and as a share of the basket. Null when our service sent no SOL price: the cost is then shown in SOL.
  totalMicros: number | null
  pctOfBasket: number | null
  solUsdMicros: number | null
  newAccounts: number
  // Wrapped SOL the wallet already held that the basket turns into plain SOL: the most any one leg does, since the account closes once. The buy runs only once unwrapOk is set.
  unwrapsLamports: number
}

export interface QuotedBasket {
  week: string
  owner: string
  budgetMicros: number
  legs: QuotedLeg[]
  plan: BasketPlan
  dropped: { assetId: string; name: string; reason: string; micros?: number }[]
  cost: BasketCost
  approvals: number
  mode: 'sign' | 'signAndSend'
  maxPerRequest: number
  balances: { usdcMicros: number; lamports: number }
  // Set by the review screen once the person has seen cost.unwrapsLamports and agreed to it.
  unwrapOk?: boolean
  // When the oldest price in it arrived.
  at: number
}

// What the wallet is asked to sign for a leg, taken from the review and from nowhere else.
const reviewedLeg = (q: QuotedLeg): Leg => ({
  assetId: q.assetId,
  at: q.at,
  decimals: q.decimals,
  image: q.image,
  issuer: q.issuer,
  kind: q.kind,
  micros: q.micros,
  mint: q.mint,
  multiplier: q.multiplier,
  name: q.name,
  outAmount: q.outAmount,
  priceImpactPct: q.priceImpactPct,
  reference: q.reference,
  roundTripPct: q.roundTripPct,
  routeMints: q.routeMints,
  symbol: q.symbol,
  txBase64: q.txBase64,
})

function quotedLeg(p: Prepared, reference: number | null): QuotedLeg {
  const inShares = (raw: string) => sharesFromRaw(rawUiAmount(raw, p.spec.decimals), p.spec.multiplier)
  const [shares, minShares] = [inShares(p.outAmount), inShares(p.minOut)]
  if (shares === null || minShares === null) throw new BasketError('The share size of ' + p.spec.name + ' could not be read.')
  return {
    ...p.spec,
    at: p.at,
    feeLamports: p.feeLamports,
    minOut: p.minOut,
    minShares,
    newAccounts: p.newAccounts,
    outAmount: p.outAmount,
    priceImpactPct: p.priceImpactPct,
    reference,
    rentLamports: p.rentLamports,
    roundTripPct: p.roundTripPct,
    routeMints: p.routeMints,
    shares,
    txBase64: p.txBase64,
    unwrapsLamports: p.unwrapsLamports,
  }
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

const NOT_SENT = 'Not sent to your wallet yet'

// The last question before the wallet opens: is every one of these tokens still offered where this phone is now.
const allowedHere = (built: readonly { spec: LegSpec }[]) =>
  assertCountryAllowed(built.map((b) => b.spec.issuer)).catch((e: unknown) => {
    throw new BasketError(message(e))
  })
const HELD = 'This basket is already bought or in progress. Retry failed legs from its order.'

// One order per period: a basket already started is finished from its order (failed legs are retried), never quoted or bought again.
function assertNoOrder(week: string, owner: string) {
  try {
    assertReadable(orderStore)
  } catch (e) {
    throw new BasketError(message(e))
  }
  if (getOrders().some((o) => o.week === week && o.owner === owner)) throw new BasketError(HELD)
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
    issuer: s.issuer ?? undefined,
  }
}

// The tokens our service offers for one company, the one it picked first.
const offers = (s: BasketLeg): BasketLeg[] => [s, ...(s.others ?? []).map((o) => ({ ...s, ...o }))]

// The first offered token that passes every check. When none does, the reason is the first one's.
async function firstThatPasses(owner: string, tries: { spec: LegSpec; trip: number | null | undefined }[], reference: number): Promise<Prepared> {
  let why: unknown
  for (const { spec, trip } of tries)
    try {
      return await prepareLeg(owner, spec, reference, trip)
    } catch (e) {
      if (!(e instanceof BasketError || e instanceof SwapVerifyError)) throw e
      why ??= e
    }
  throw why
}

// A review Jupiter cut short keeps the legs it had priced, so the next try asks only for the rest. Old prices are not kept: a review lives two minutes and the person has to read it.
const KEEP_MS = 60_000
const TOO_SLOW_MS = 75_000
let cutShort: { owner: string; legs: Map<string, Prepared> } | null = null

// Builds the quote the user approves: every leg priced, built, verified and dry-run, the real total cost, and how many wallet approvals it takes.
export async function quoteBasket(plan: BasketPlan, owner: string, wallet: Wallet, onLeg?: (p: LegProgress) => void): Promise<QuotedBasket> {
  const week = openWeek(Date.now())
  if (plan.week !== week) throw new BasketError('This basket was planned for an earlier period. Plan it again.')
  const spend = gate(week)
  await recheck(owner, week)
  assertNoOrder(week, owner)
  const support = await walletSupport(wallet, owner)
  if (support.mode === 'none')
    throw new BasketError('Your wallet cannot sign transactions for a basket, so it cannot start.')

  const names = new Map<string, string>()
  const server = new Map<string, BasketLeg>()
  const prepared = new Map<string, Prepared>()
  const references = new Map<string, number>()
  let solReference: BasketQuote['solReference']
  const dropped: QuotedBasket['dropped'] = []
  const earlier = cutShort?.owner === owner ? cutShort.legs : new Map<string, Prepared>()
  cutShort = null

  const never = plan.legs.map((l) => l.assetId).filter((id) => spend.never.includes(id))
  const planned = plannedMicros(plan)
  const start = never.length
    ? {
        ...dropLegs(plan, never),
        planned,
        dropped: [...(plan.dropped ?? []), ...never.map((id) => ({ assetId: id, reason: 'You chose never to buy this company', micros: planned[id] }))],
      }
    : plan

  const assess = async (p: BasketPlan) => {
    const res = await shelfApi.basket(
      p.legs.map((l) => l.assetId),
      p.legs.map((l) => l.micros),
      p.indexMicros || undefined,
      spend.country,
    )
    solReference = res.solReference
    const byId = new Map(res.legs.map((l) => [l.id, l]))
    const asked = [
      ...p.legs.map((l) => ({ id: l.assetId, micros: l.micros })),
      ...(p.indexMicros ? [{ id: INDEX_LEG, micros: p.indexMicros }] : []),
    ]
    const out: Record<string, string | null> = {}
    for (const [i, { id, micros }] of asked.entries()) {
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
          const tries = offers(s).flatMap((o) => {
            const one = specOf(id, micros, o)
            return typeof one === 'string' ? [] : [{ spec: one, trip: o.roundTripPct }]
          })
          try {
            if (!prepared.has(key)) {
              const reference = await referenceOf(s, res.servedAt)
              onLeg?.({ n: i + 1, name: spec.name, of: asked.length })
              if (Date.now() - Math.min(...[...prepared.values()].map((p) => p.at)) > TOO_SLOW_MS) throw new JupiterBusy()
              const old = earlier.get(key)
              const kept = old && Date.now() - old.at < KEEP_MS && tries.some((t) => t.spec.mint === old.spec.mint)
              prepared.set(key, kept ? old : await firstThatPasses(owner, tries, reference))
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

  const resolved = await resolvePlan(start, assess).catch((e: unknown) => {
    if (e instanceof JupiterDown) cutShort = { legs: prepared, owner }
    throw e
  })
  for (const d of resolved.dropped) dropped.push({ ...d, name: d.assetId === INDEX_LEG ? INDEX_NAME : (names.get(d.assetId) ?? d.assetId) })
  const final = resolved.plan
  const ids = [
    ...final.legs.map((l) => ({ id: l.assetId, micros: l.micros })),
    ...(final.indexMicros ? [{ id: INDEX_LEG, micros: final.indexMicros }] : []),
  ]
  if (!ids.length)
    throw new BasketError(
      sentences(['Nothing in this basket can be bought right now', ...dropped.map((d) => d.name + ': ' + d.reason)]),
    )

  const legs = ids.map(({ id, micros }) => quotedLeg(prepared.get(id + ':' + micros)!, references.get(id)!))
  const budgetMicros = ids.reduce((s, l) => s + l.micros, 0)
  const cost = totalCost(legs, budgetMicros, solReference)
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
    at: Math.min(...legs.map((l) => l.at)),
  }
}

function totalCost(
  legs: { feeLamports: number; rentLamports: number; newAccounts: number; unwrapsLamports: number }[],
  budgetMicros: number,
  sol: BasketQuote['solReference'],
): BasketCost {
  const feeLamports = legs.reduce((s, l) => s + l.feeLamports, 0)
  const rentLamports = legs.reduce((s, l) => s + l.rentLamports, 0)
  const totalLamports = feeLamports + rentLamports
  // The price only turns SOL into dollars on the screen, so it comes from our service or not at all: Jupiter is never asked for it.
  const solUsdMicros = sol && Number.isFinite(sol.price) && sol.price > 0 ? Math.round(sol.price * 1e6) : null
  const totalMicros = solUsdMicros === null ? null : Math.ceil((totalLamports * solUsdMicros) / 1e9)
  return {
    feeLamports,
    rentLamports,
    totalLamports,
    totalMicros,
    pctOfBasket: totalMicros === null ? null : (totalMicros / budgetMicros) * 100,
    solUsdMicros,
    newAccounts: legs.reduce((s, l) => s + l.newAccounts, 0),
    unwrapsLamports: Math.max(0, ...legs.map((l) => l.unwrapsLamports)),
  }
}

export interface BuiltLeg {
  spec: LegSpec
  outAmount: string
  txBase64: string
  lastValidBlockHeight: number
  // The chain slot the blockhash was read at: the wallet's history is searched back to here.
  startSlot?: number
  // What the person approved for this leg: Retry may not cost more than a fifth over it.
  feeLamports?: number
  rentLamports?: number
}

export interface Skipped {
  assetId: string
  reason: string
}

// How long the people have to approve: every transaction in an approval carries a blockhash read just before the wallet opened.
export interface ApprovalWindow {
  assetIds: string[]
  // When the blockhash runs out: an approval after this is never sent.
  expiresAt: number
  secondsLeft: number
  // When the app stops waiting for the wallet, a grace after expiresAt: an answer before this is still handled.
  answerBy: number
}

export interface SignOptions {
  // Runs just before each approval opens the wallet: sets a fresh blockhash and runs the static check on the final bytes.
  refresh?: (group: BuiltLeg[]) => Promise<BuiltLeg[]>
  onWindow?: (window: ApprovalWindow) => void
  // Sign mode only: runs after each approval is saved, to send what was signed.
  afterGroup?: () => Promise<void>
  // Runs right before every wallet request, after everything that can wait on the network. Throwing stops it.
  beforeWallet?: () => void
}

// MWA answers in which the wallet itself says it signed nothing: declined, not authorized, bad payloads, too many payloads, method missing, no wallet.
// "Not submitted" (-4), a closed session, Back, a timeout and an unclear error are not on this list: the wallet may have sent.
const NOT_SIGNED_CODES = new Set<unknown>([-1, -2, -3, -5, -32601, 'ERROR_WALLET_NOT_FOUND'])
const code = (e: unknown) => (e as { code?: unknown })?.code
export const signedNothing = (e: unknown) => NOT_SIGNED_CODES.has(code(e))

// The wallet may never answer. The app stops waiting once the approval window and a grace have passed; the late answer is dropped and never sent.
const ANSWER_GRACE_MS = 30_000
export class ApprovalTimeout extends Error {
  constructor() {
    super('The approval time ran out before your wallet answered.')
  }
}
// From the moment the wallet opens to the moment the app stops waiting for its answer. The screens show this deadline, so what they say matches what the engine does.
export const APPROVAL_ANSWER_MS = windowSeconds(BLOCKS_VALID) * 1000 + ANSWER_GRACE_MS
export const withinApproval = <T>(answer: Promise<T>): Promise<T> => within(answer, APPROVAL_ANSWER_MS, () => new ApprovalTimeout())

// Stops waiting for an answer after ms by the phone clock, polled every second; the late answer is dropped.
function within<T>(answer: Promise<T>, ms: number, timeout: () => Error): Promise<T> {
  const last = Date.now() + ms
  return new Promise<T>((resolve, reject) => {
    let over = false
    const watch = () => {
      if (over) return
      if (Date.now() >= last) {
        over = true
        reject(timeout())
      } else setTimeout(watch, 1000)
    }
    setTimeout(watch, 1000)
    answer.then(
      (v) => {
        if (over) return
        over = true
        resolve(v)
      },
      (e) => {
        if (over) return
        over = true
        reject(e)
      },
    )
  })
}

// Any way the person left the wallet: also session cancelled or never opened. Read from the error code as well as its text. Only a wallet that signs and does not send can treat these as "nothing was sent".
const LEFT_WALLET = ['ERROR_ASSOCIATION_CANCELLED', 'Local association cancelled by user', 'Timed out waiting for local association to be ready', 'CancellationException', 'TimeoutException', 'Timed out waiting for response']
export const leftWallet = (e: unknown) =>
  signedNothing(e) || LEFT_WALLET.some((w) => message(e).includes(w) || String(code(e) ?? '').includes(w))

// An error text that is already plain is kept. A raw one (an exception name, a code, a link) never reaches a person or a saved order: friendlyError is the one place that turns it into words.
const stopped = (e: unknown, signOnly: boolean) => {
  const plain = friendlyError(e)
  return 'Your wallet stopped before confirming' + (plain === message(e) ? ': ' + plain : signOnly ? '. Nothing was sent.' : '. Check your wallet before buying again.')
}

// signOnly: the wallet signs and the app sends, so leaving the wallet in any way means nothing was sent.
export const walletWords = (e: unknown, signOnly = false) =>
  (signOnly ? leftWallet(e) : signedNothing(e))
    ? 'Nothing was signed in your wallet.'
    : stopped(e, signOnly)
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
    feeLamports: b.feeLamports,
    rentLamports: b.rentLamports,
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

// The network refuses a transaction whose owner signature does not verify, and the leg would sit as "confirming" for nothing. Checked in the app, in plain JS (works on Hermes), before anything is saved as signed or sent.
export function assertSignedByOwner(owner: string | undefined, tx: Transaction): void {
  const sig = owner ? tx.signatures[owner as Address] : null
  let ok = false
  try {
    ok = !!sig && ed25519.verify(sig, Uint8Array.from(tx.messageBytes), Uint8Array.from(getAddressEncoder().encode(address(owner as string))))
  } catch {
    ok = false
  }
  if (!ok) throw new BasketError('Your wallet did not sign correctly. Nothing was sent.')
}

const sameBytes = (a: ArrayLike<number>, b: ArrayLike<number>) =>
  a.length === b.length && Array.from(a).every((x, i) => x === b[i])

const chunks = <T>(xs: T[], n: number): T[][] =>
  Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n))

function announce(onWindow: SignOptions['onWindow'], group: BuiltLeg[]) {
  const secondsLeft = windowSeconds(BLOCKS_VALID)
  const now = Date.now()
  onWindow?.({ assetIds: group.map((b) => b.spec.assetId), secondsLeft, expiresAt: now + secondsLeft * 1000, answerBy: now + APPROVAL_ANSWER_MS })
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
  const stopped = (assetId: string, reason: string) =>
    stoppedLeg(
      built.find((b) => b.spec.assetId === assetId)!,
      reason,
    )
  const groups = chunks(built, support.maxPerRequest)
  if (support.mode === 'sign') {
    let first = true
    const save = (legs: OrderLeg[]) => {
      commit(legs)
      first = false
    }
    for (const [gi, group0] of groups.entries()) {
      try {
        const group = opts.refresh ? await opts.refresh(group0) : group0
        opts.beforeWallet?.()
        announce(opts.onWindow, group)
        const txs = group.map((b) => txFrom(b.txBase64))
        const signed = await withinApproval(wallet.signTransactions(txs))
        if (signed.length !== txs.length)
          throw new BasketError(
            'Your wallet signed ' + signed.length + ' of ' + txs.length + ' transactions, so nothing was sent.',
          )
        const legs = group.map((b, i) => {
          if (!sameBytes(signed[i].messageBytes, txs[i].messageBytes))
            throw new BasketError('Your wallet changed a transaction, so nothing was sent.')
          assertSignedByOwner(wallet.account?.address, signed[i])
          return legOf(b, {
            signature: getSignatureFromTransaction(signed[i]),
            tx: getBase64EncodedWireTransaction(signed[i]),
          })
        })
        // Each approval is saved and sent before the next one opens, so a slow later approval cannot run out the time of an earlier one.
        save(legs)
        await opts.afterGroup?.()
      } catch (e) {
        if (first && !(e instanceof ApprovalTimeout)) {
          if (refusedBeforeWallet(e)) throw e
          throw new BasketError(walletWords(e, true))
        }
        const why = refusedBeforeWallet(e) ? message(e) : e instanceof ApprovalTimeout ? e.message + ' Nothing was sent.' : walletWords(e, true)
        const rest = groups.slice(gi).flat()
        for (const b of rest) skipped.push({ assetId: b.spec.assetId, reason: why })
        commit(rest.map((b) => stopped(b.spec.assetId, why)))
        break
      }
    }
    return skipped
  }
  // Saved before the wallet opens: a purchase that lands is looked for from this slot on.
  const startSlot = await mainnetRpc
    .getSlot({ commitment: 'confirmed' })
    .send(net())
    .then(Number)
    .catch(() => {
      throw new BasketError('Could not read the network to note where this purchase starts, so nothing was signed.')
    })
  commit(built.map((b) => legOf({ ...b, startSlot: b.startSlot ?? startSlot }, { status: 'sent', signature: '', walletSent: true })))
  for (const [gi, group0] of groups.entries()) {
    const ids = group0.map((b) => b.spec.assetId)
    try {
      const group = opts.refresh ? await opts.refresh(group0) : group0
      opts.beforeWallet?.()
      announce(opts.onWindow, group)
      const sigs = await withinApproval(
        wallet.signAndSendTransactions(
          group.map((b) => txFrom(b.txBase64)),
          0n,
        ),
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

// Each leg of a review on its own: one that fails is kept with its reason and the others go on.
async function each<T extends LegSpec>(legs: readonly T[], run: (leg: T) => Promise<Prepared>, onLeg?: (p: LegProgress) => void): Promise<{ built: Prepared[]; skipped: Skipped[] }> {
  const built: Prepared[] = []
  const skipped: Skipped[] = []
  for (const [i, leg] of legs.entries()) {
    try {
      onLeg?.({ n: i + 1, name: leg.name, of: legs.length })
      built.push(await run(leg))
    } catch (e) {
      if (e instanceof LegRefused || e instanceof SwapVerifyError) skipped.push({ assetId: leg.assetId, reason: e.message })
      else throw e
    }
  }
  return { built, skipped }
}

// The reviewed swaps, proven again as the chain stands now. Jupiter is not asked: what was reviewed is what is signed, so the least it pays is the number the person read.
// Jupiter's blockhash runs out before a review does, and a node reports no fee for an old one, so a fresh one goes in first.
async function proveReviewed(owner: string, legs: readonly QuotedLeg[], onLeg?: (p: LegProgress) => void) {
  const { value } = await mainnetRpc
    .getLatestBlockhash({ commitment: 'confirmed' })
    .send(net())
    .catch(() => {
      throw new BasketError('Could not read the network to check this purchase, so nothing was signed. Try again.')
    })
  const { built, skipped } = await each(
    legs,
    async (q) => {
      const leg = reviewedLeg(q)
      const p = await proveLeg(owner, { ...leg, txBase64: withBlockhash(leg.txBase64, value.blockhash) })
      if (p.minOut !== q.minOut) throw new LegRefused('The least this swap pays is not what the review showed, so it was not bought.')
      return p
    },
    onLeg,
  )
  return { built: built.map((b) => ({ ...b, lastValidBlockHeight: Number(value.lastValidBlockHeight) })), skipped }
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

// Proves every reviewed swap again, then asks the wallet. A leg that cannot be bought now stays on the order as a failed leg with its reason.
export async function buyBasket(
  quoted: QuotedBasket,
  wallet: Wallet,
  opts: { onWindow?: (window: ApprovalWindow) => void; onLeg?: (p: LegProgress) => void } = {},
): Promise<BuyResult> {
  if (busy) throw new BasketError('A purchase is already running.')
  busy = true
  try {
    if (quoteStale(quoted.at)) throw new BasketError('This quote is out of date. Get a new one.')
    const week = openWeek(Date.now())
    if (quoted.week !== week) throw new BasketError('This basket belongs to an earlier period. Get a new one.')
    const spend = gate(week)
    if (wallet.account?.address !== quoted.owner)
      throw new BasketError('The connected wallet is not the one this basket was made for.')
    if (quoted.legs.some((l) => spend.never.includes(l.assetId)))
      throw new BasketError('This basket has a company you chose never to buy. Get a new one.')
    await recheck(quoted.owner, week)
    assertNoOrder(week, quoted.owner)
    const support = await walletSupport(wallet, quoted.owner)
    if (support.mode === 'none')
      throw new BasketError('Your wallet cannot sign transactions for a basket, so it cannot start.')
    const was = new Map(quoted.legs.map((l) => [l.assetId, l.outAmount]))
    const { built, skipped } = await proveReviewed(quoted.owner, quoted.legs, opts.onLeg)
    if (!built.length)
      throw new BasketError('No leg could be bought right now: ' + sentences(skipped.map((s) => s.reason)))
    assertUnwrapAgreed(Math.max(0, ...built.map((b) => b.unwrapsLamports)), quoted.unwrapOk, quoted.cost.unwrapsLamports)
    // Fees and rent may grow by a fifth over what was approved on the review screen, no more.
    const approved = quoted.legs
      .filter((l) => built.some((b) => b.spec.assetId === l.assetId))
      .reduce((s, l) => s + l.feeLamports + l.rentLamports, 0)
    if (feesRoseOver(approved, lamportsFor(built)))
      throw new FeeRise('Network fees and account rent are now higher than the basket you approved. Get a new quote.')
    assertCanPay(
      await balances(quoted.owner),
      built.reduce((s, b) => s + b.spec.micros, 0),
      lamportsFor(built),
    )
    await allowedHere(built)
    const expects = new Map(built.map((b) => [b.spec.assetId, b.expect]))
    for (const b of built) {
      const q = quoted.legs.find((l) => l.assetId === b.spec.assetId)!
      b.feeLamports = q.feeLamports
      b.rentLamports = q.rentLamports
    }
    const refused = skipped.map((s) => {
      const q = quoted.legs.find((l) => l.assetId === s.assetId)!
      return stoppedLeg(
        { spec: q, outAmount: was.get(s.assetId)!, txBase64: '', lastValidBlockHeight: 0, feeLamports: q.feeLamports, rentLamports: q.rentLamports },
        s.reason,
      )
    })
    // Every planned leg is on the order before the first approval opens. A leg the wallet has not been asked about is stored as failed, so an app kill leaves it on the receipt and Retry buys it.
    const order: Order = {
      id: `${week}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
      week,
      owner: quoted.owner,
      createdAt: Date.now(),
      legs: [...built.map((b) => stoppedLeg(b, NOT_SENT)), ...refused],
    }
    startOrder(orderStore, order)
    let failed: Skipped[]
    try {
      failed = await signAndRecord(
        wallet,
        support,
        order.id,
        built,
        (legs) => void fillLegs(orderStore, order.id, legs),
        orderStore,
        {
          refresh: (group) => freshen(group, expects),
          beforeWallet: () => {
            if (quoteStale(quoted.at)) throw new BasketError('This quote is out of date. Get a new one.')
          },
          onWindow: opts.onWindow,
          afterGroup: () => sendSigned(order.id),
        },
      )
    } catch (e) {
      // signAndRecord throws only when no leg reached the wallet: the unsent order goes and the week is open again.
      dropOrder(orderStore, order.id)
      throw e
    }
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

export interface QuotedRetry extends Omit<QuotedBasket, 'plan'> {
  orderId: string
}

// What a retry needs before anything is built: the open order, a wallet that is the buyer, and the legs the chain says may be bought again.
async function retryScope(orderId: string, wallet: Wallet) {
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
  return { order, support, mode: support.mode, open }
}

const movedFrom = (l: OrderLeg, mint: string) => (mint === l.mint ? {} : { mintChanged: true, previousMint: l.mint })

const specOfLeg = (l: OrderLeg): LegSpec => ({
  assetId: l.assetId,
  kind: l.assetId === INDEX_LEG ? 'index' : 'company',
  name: l.name,
  symbol: l.symbol,
  image: null,
  mint: l.mint,
  decimals: l.decimals,
  multiplier: l.multiplier as number,
  micros: l.micros,
})

// The review of a retry: the chain is read first (a leg that may still land is never offered), then each chosen leg is priced, built, verified and dry-run like a basket leg.
// Nothing here opens the wallet. retryLegs buys only what this returned, and only while it is fresh.
export async function quoteRetry(order: Order, ids: string[], wallet: Wallet, onLeg?: (p: LegProgress) => void): Promise<QuotedRetry> {
  const { support, mode, open: all } = await retryScope(order.id, wallet)
  const open = all.filter((l) => ids.includes(l.assetId))
  if (!open.length) throw new BasketError('Nothing to retry in this basket.')
  const { refs, served, solReference } = await referencesFor(open.map(specOfLeg))
  // Each leg is held to what the service says now, as in a new basket: buyable, the amount asked, and today's share size (a split since the first try changes it).
  const refused: Skipped[] = []
  const specs: LegSpec[] = []
  const trips = new Map<string, number | null | undefined>()
  for (const l of open) {
    // The token the first try was for, when it is still offered; otherwise the one our service picks now.
    const answer = served.get(l.assetId)
    const s = answer && (offers(answer).find((o) => o.mint === l.mint) ?? answer)
    const multiplier = s ? validMultiplier(s.multiplier) : null
    const moved = !!s && s.mint !== l.mint
    const why = !s
      ? 'No live quote for this company right now'
      : !s.buyable
        ? (s.reason ?? 'Not buyable right now')
        : moved && !(mintMayChange(l) && s.mint && s.decimals !== null)
          ? TOKEN_MOVED
          : s.micros !== l.micros
            ? 'The quote was for a different amount'
            : multiplier === null
              ? 'The share size of this token could not be read, so it is not offered'
              : null
    if (why !== null) refused.push({ assetId: l.assetId, reason: why })
    else trips.set(l.assetId, s!.roundTripPct)
    if (why === null) specs.push({ ...specOfLeg(l), ...(moved ? { mint: s!.mint!, decimals: s!.decimals!, symbol: s!.symbol ?? l.symbol } : {}), issuer: s!.issuer ?? undefined, multiplier: multiplier! })
  }
  // The review shows today's price and cost, whatever the first attempt cost: only retryLegs holds a purchase to what the person saw here.
  const { built, skipped: unbuilt } = await each(specs, (spec) => prepareLeg(order.owner, spec, refs.get(spec.assetId), trips.get(spec.assetId)), onLeg)
  const skipped = [...refused, ...unbuilt]
  if (!built.length)
    throw new BasketError('No leg could be bought right now: ' + sentences(skipped.map((s) => s.reason)))
  const legs: QuotedLeg[] = built.map((p) => ({ ...quotedLeg(p, refs.get(p.spec.assetId) ?? null), ...movedFrom(open.find((l) => l.assetId === p.spec.assetId)!, p.spec.mint) }))
  const budgetMicros = legs.reduce((s, l) => s + l.micros, 0)
  return {
    orderId: order.id,
    week: order.week,
    owner: order.owner,
    budgetMicros,
    legs,
    dropped: skipped.map((s) => ({ assetId: s.assetId, name: open.find((l) => l.assetId === s.assetId)?.name ?? s.assetId, reason: s.reason })),
    cost: totalCost(legs, budgetMicros, solReference),
    approvals: approvalsFor(legs.length, support),
    mode,
    maxPerRequest: support.maxPerRequest,
    balances: await balances(order.owner),
    at: Math.min(...legs.map((l) => l.at)),
  }
}

// Proves the swaps of a reviewed retry again, signs and sends them. The review is the only way in: no review, an old one, a swap that no longer pays its least, or fees and rent over a fifth above it, and the wallet stays closed.
export async function retryLegs(
  orderId: string,
  wallet: Wallet,
  quoted: QuotedRetry,
  opts: { onWindow?: (window: ApprovalWindow) => void; onLeg?: (p: LegProgress) => void } = {},
): Promise<BuyResult> {
  if (busy) throw new BasketError('A purchase is already running.')
  busy = true
  try {
    if (!quoted || quoted.orderId !== orderId) throw new BasketError('Review this retry first. Nothing was bought.')
    if (quoteStale(quoted.at)) throw new BasketError('This review is out of date. Review the retry again.')
    const { order, support, open } = await retryScope(orderId, wallet)
    if (quoted.owner !== order.owner) throw new BasketError('This review was made for another wallet. Review the retry again.')
    const pairs = open.flatMap((l) => {
      const q = quoted.legs.find(
        (x) => x.assetId === l.assetId && x.micros === l.micros && (x.mint === l.mint || (x.mintChanged && x.previousMint === l.mint && mintMayChange(l))),
      )
      return q ? [{ l, q }] : []
    })
    if (!pairs.length) throw new BasketError('Nothing to retry in this basket.')
    // The share size is the one the review read from the service today, not the one the first try stored.
    if (pairs.some((p) => validMultiplier(p.q.multiplier) === null))
      throw new BasketError('The share size of a token in this basket could not be read.')
    const { built, skipped } = await proveReviewed(order.owner, pairs.map((p) => p.q), opts.onLeg)
    if (!built.length)
      throw new BasketError('No leg could be bought right now: ' + sentences([...skipped.map((s) => s.reason), 'Review the retry again']))
    assertUnwrapAgreed(Math.max(0, ...built.map((b) => b.unwrapsLamports)), quoted.unwrapOk, quoted.cost.unwrapsLamports)
    const reviewed = built.map((b) => pairs.find((p) => p.q.assetId === b.spec.assetId)!.q)
    if (feesRoseOver(reviewed.reduce((s, q) => s + q.feeLamports + q.rentLamports, 0), lamportsFor(built)))
      throw new FeeRise('Network fees and account rent are now higher than the retry you reviewed. Review it again.')
    assertCanPay(
      await balances(order.owner),
      built.reduce((s, b) => s + b.spec.micros, 0),
      lamportsFor(built),
    )
    built.forEach((b, i) => {
      b.feeLamports = reviewed[i].feeLamports
      b.rentLamports = reviewed[i].rentLamports
    })
    await allowedHere(built)
    const expects = new Map(built.map((b) => [b.spec.assetId, b.expect]))
    const failed = await signAndRecord(
      wallet,
      support,
      orderId,
      built,
      (legs) => void restartLegs(orderStore, orderId, legs),
      orderStore,
      {
        refresh: (group) => freshen(group, expects),
        beforeWallet: () => {
          if (quoteStale(quoted.at)) throw new BasketError('This review is out of date. Review the retry again.')
        },
        onWindow: opts.onWindow,
        afterGroup: () => sendSigned(orderId),
      },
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

// What the service says now about each leg of a retry: the independent price per share (a missing price refuses that leg) and the leg itself.
async function referencesFor(specs: LegSpec[]): Promise<{ refs: Map<string, number | null>; served: Map<string, BasketLeg>; solReference: BasketQuote['solReference'] }> {
  const companies = specs.filter((s) => s.assetId !== INDEX_LEG)
  const index = specs.find((s) => s.assetId === INDEX_LEG)
  const res = await shelfApi
    .basket(
      companies.map((s) => s.assetId),
      companies.map((s) => s.micros),
      index?.micros,
      getSpend().country,
    )
    .catch((e: unknown) => {
      throw new BasketError(/your country/.test(message(e)) ? message(e) : 'Could not check current prices, so nothing was bought.')
    })
  const refs = new Map<string, number | null>()
  const served = new Map<string, BasketLeg>(res.legs.map((l) => [l.id, l]))
  for (const l of res.legs) refs.set(l.id, await referenceOf(l, res.servedAt).catch(() => null))
  if (index) {
    refs.set(INDEX_LEG, res.index ? await referenceOf(res.index, res.servedAt).catch(() => null) : null)
    if (res.index) served.set(INDEX_LEG, res.index)
  }
  return { refs, served, solReference: res.solReference }
}
