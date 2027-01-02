import { heard, walletMode, type WalletMode } from '@/features/basket/util/buy-gate'
import {
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getSignatureFromTransaction,
  getTransactionDecoder,
} from '@solana/kit'
import type { useMobileWallet } from '@wallet-ui/react-native-kit'
import { createMMKV } from 'react-native-mmkv'

import { chain } from '@/features/basket/data-access/basket-orders'
import { getSpend } from '@/features/basket/data-access/spend-store'
import { buyBlock } from '@/features/basket/util/basket'
import {
  APPROVAL_ANSWER_MS,
  ApprovalTimeout,
  assertMainnet,
  BLOCKS_VALID,
  chainNow,
  FeeRise,
  feesRoseOver,
  MAX_FUTURE_MS,
  MAX_IMPACT_PCT,
  assertSignedByOwner,
  assertUnwrapAgreed,
  assertWayBack,
  quoteStale,
  signedNothing,
  walletSupport,
  walletWords,
  withinApproval,
} from '@/features/basket/util/buy-basket'
import { askJupiter, assemble, NO_WALLET_YET, type JupBuild } from '@/features/basket/util/jupiter'
import {
  adoptSignatures,
  assertReadable,
  broadcast,
  expireLate,
  inFlight,
  OrderError,
  recoverMint,
  releaseIntents,
  resume,
  settle,
  startOrder,
  trackStore,
  type Order,
  type OrderStore,
} from '@/features/basket/util/order'
import {
  assertNearReference,
  assertQuoteMatches,
  checkGroundTruth,
  routeMintsOf,
  SimulationFailed,
  verifyBuySwap,
  withBlockhash,
} from '@/features/basket/util/verify-swap'
import { judgeQuote, windowSeconds } from '@/features/sell/util/sell-math'
import { SHELF_API_URL } from '@/features/shelf/data-access/shelf-api'
import { assertKnownMint } from '@/features/shelf/util/known-mint'
import { rawUiAmount, sharesFromRaw } from '@/features/shelf/util/shares'
import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const SOL_MINT = 'So11111111111111111111111111111111111111112'
const NET_TIMEOUT_MS = 10_000
const MAX_SAVED_BUYS = 50

export type PayWith = 'USDC' | 'SOL'

export interface Quote {
  inputMint: string
  outputMint: string
  inAmount: string
  outAmount: string
  priceImpactPct: string
  routePlan: { swapInfo: { label: string; inputMint?: string; outputMint?: string } }[]
  // The purchase Jupiter built with this price, for the wallet in owner.
  txBase64?: string
  // The least those bytes allow it to pay, in raw token units.
  minOut?: string
  // The dollar amount the person asked to spend, in millionths.
  usdMicros: number
  // The clock when the quote was made: an old one is never signed.
  at?: number
  // What the network itself reports for the proven swap, read when the quote was made for a wallet. executeBuy refuses a buy whose fee plus rent rose a fifth past it.
  cost?: BuyCost
  // Set by the review screen once the person has seen cost.unwrapsLamports and agreed to it.
  unwrapOk?: boolean
  // The wallet this quote was proven for. executeBuy refuses any other.
  owner?: string
}

export interface BuyCost {
  feeLamports: number
  rentLamports: number
  newAccounts: number
  // Wrapped SOL the wallet already held that this swap would close and hand back as plain SOL. The review says so; the buy runs only once the person has agreed (unwrapOk).
  unwrapsLamports: number
}

// What the screen knows about the company: the name for the saved record, and the price per share from our own service to hold the quote to.
export interface BuyAsset {
  // The token the other fields describe. A quote for any other mint is refused, so one issuer's decimals and share size never value another issuer's token.
  mint: string
  // The company, as the token list in the app names it.
  company: string
  issuer: string
  name: string
  symbol: string
  decimals: number
  multiplier: number | null
  reference: number | null
  // The independent SOL price from our own service, and the service's own clock (its Date header) when it answered. Paying with SOL needs both.
  solReference?: SolReference | null
  servedAt?: number
  // performance.now() when that answer arrived (the screen passes it from the asset it read).
  heardAt?: number
  // Date.now() at the same moment: Android's performance.now() stands still while the phone sleeps, so the age is the larger of both clocks.
  heardWall?: number
}

export interface SolReference {
  price: number
  source: string
  at: string
}

const MAX_SOL_PRICE_AGE_MS = 3_600_000
const SOL_PRICE_TOLERANCE = 0.05

// The SOL a buy takes, valued at an independent SOL price, must be within 5% of the dollars asked. A missing, undated, stale (over an hour) or future-dated price refuses paying with SOL; paying with USDC never needs it.
export async function assertSolPrice(q: Pick<Quote, 'inputMint' | 'inAmount' | 'usdMicros'>, asset: Pick<BuyAsset, 'solReference' | 'servedAt' | 'heardAt' | 'heardWall'> | undefined) {
  if (q.inputMint !== SOL_MINT) return
  const ref = asset?.solReference
  if (!ref || typeof ref.price !== 'number' || !Number.isFinite(ref.price) || !(ref.price > 0))
    throw new Error('There is no independent SOL price right now, so paying with SOL is not offered. Pay with USDC.')
  const at = Date.parse(ref.at ?? '')
  if (!Number.isFinite(at)) throw new Error('The independent SOL price has no date, so paying with SOL is not offered. Pay with USDC.')
  const served = asset.servedAt ?? (await chainNow().catch(() => NaN))
  if (!Number.isFinite(served)) throw new Error('Could not read the time to check the SOL price, so paying with SOL is not offered. Pay with USDC.')
  // The service's clock when it answered, plus the time since: the larger of the steady clock (the phone's date setting cannot move it, sleep stops it) and the phone date (sleep does not stop it, a date set back cannot lower the steady one).
  const since =
    asset.servedAt === undefined
      ? 0
      : Math.max(asset.heardAt !== undefined ? performance.now() - asset.heardAt : 0, Date.now() - (asset.heardWall ?? served))
  const now = served + Math.max(0, since)
  if (now - at > MAX_SOL_PRICE_AGE_MS) throw new Error('The independent SOL price is more than an hour old, so paying with SOL is not offered. Pay with USDC.')
  if (at - served > MAX_FUTURE_MS) throw new Error('The independent SOL price is dated in the future, so paying with SOL is not offered. Pay with USDC.')
  const asked = q.usdMicros / 1e6
  const worth = (Number(q.inAmount) / 1e9) * ref.price
  if (!Number.isFinite(worth) || Math.abs(worth - asked) > asked * SOL_PRICE_TOLERANCE)
    throw new Error(`This takes ${Number(q.inAmount) / 1e9} SOL, worth about $${worth.toFixed(2)} at the independent SOL price, for $${asked.toFixed(2)} asked. That is more than 5% apart, so nothing was sent.`)
}

const WRONG_TOKEN = 'This quote is for a different token than the one being bought, so nothing was sent. Get a new quote.'

// What the quote pays out, in shares by the stock's own decimals and multiplier, priced against the independent reference. Run when the quote is made and again before the wallet is asked.
function assertShareValue(q: Pick<Quote, 'outAmount' | 'usdMicros'>, asset: Pick<BuyAsset, 'decimals' | 'multiplier' | 'reference'>) {
  const shares = sharesFromRaw(rawUiAmount(q.outAmount, asset.decimals), asset.multiplier)
  if (shares === null) throw new Error('The share size of this stock could not be read, so nothing was bought.')
  assertNearReference(q.usdMicros / 1e6 / shares, asset.reference)
}

const net = () => AbortSignal.timeout(NET_TIMEOUT_MS)

// The price and the swap in one answer. With no wallet yet it is a price only.
async function build(inputMint: string, outputMint: string, amount: bigint, taker?: string): Promise<JupBuild> {
  const { status, body } = await askJupiter({ amount, inputMint, outputMint, taker })
  const b = body as (JupBuild & { error?: string }) | null
  const verdict = judgeQuote(status, b)
  if (!b || verdict !== 'ok') throw new Error((verdict !== 'no-route' && b?.error) || 'Jupiter has no route for this token right now')
  assertQuoteMatches(b, { inputMint, outputMint, amount })
  return b
}

// What this buy takes from the wallet, as the screen shows it: dollars of USDC, or the SOL amount.
export const amountPaid = (q: Pick<Quote, 'inputMint' | 'inAmount'>) =>
  q.inputMint === SOL_MINT ? `${Number(q.inAmount) / 1e9} SOL` : `$${(Number(q.inAmount) / 1e6).toFixed(2)} USDC`

// Proves the swap this quote came with, twice: the bytes by position, then the balances by simulation. Nothing is signed.
// The same transaction is proven when the quote is made and again before the wallet opens, so what is signed is what was reviewed.
async function proven(owner: string, q: Quote) {
  if (!q.txBase64) throw new Error('This quote has no purchase to sign, so nothing was sent. Get a new one.')
  const expect = {
    owner,
    inMint: q.inputMint,
    outMint: q.outputMint,
    micros: BigInt(q.inAmount),
    outAmount: q.outAmount,
    routeMints: routeMintsOf(q),
    txBase64: q.txBase64,
    rpc: mainnetRpc,
  }
  const verified = await verifyBuySwap(expect)
  const truth = await checkGroundTruth(expect, verified)
  return { expect, minOut: String(verified.minOut), cost: { feeLamports: Number(truth.fee), rentLamports: Number(truth.rent), newAccounts: truth.newAccounts, unwrapsLamports: Number(truth.unwrapped) } }
}

// USD amount to the input token's base units: USDC is 1:1, SOL is priced off a live Jupiter USDC->SOL quote.
// With the wallet's owner the swap is built and proven now, and its real fee and rent come back on the quote.
export async function quoteBuy(usdAmount: number, payWith: PayWith, outputMint: string, owner?: string, asset?: Pick<BuyAsset, 'mint' | 'company' | 'issuer' | 'solReference' | 'servedAt' | 'heardAt' | 'heardWall'> & Partial<Pick<BuyAsset, 'decimals' | 'multiplier' | 'reference'>>): Promise<Quote> {
  if (asset && asset.mint !== outputMint) throw new Error(WRONG_TOKEN)
  if (asset) assertKnownMint(asset.company, asset.issuer, outputMint)
  const once = async (): Promise<Quote> => {
    const usdMicros = Math.round(usdAmount * 1e6)
    const b =
      payWith === 'USDC'
        ? await build(USDC_MINT, outputMint, BigInt(usdMicros), owner)
        : await build(SOL_MINT, outputMint, BigInt((await build(USDC_MINT, SOL_MINT, BigInt(usdMicros), owner)).outAmount), owner)
    const base: Quote = { at: Date.now(), inAmount: b.inAmount, inputMint: b.inputMint, outAmount: b.outAmount, outputMint: b.outputMint, priceImpactPct: b.priceImpactPct, routePlan: b.routePlan, usdMicros }
    if (asset) await assertSolPrice(base, asset)
    if (asset?.decimals !== undefined) assertShareValue(base, { decimals: asset.decimals, multiplier: asset.multiplier ?? null, reference: asset.reference ?? null })
    await assertWayBack(base.outputMint, base.outAmount, usdMicros, owner ?? NO_WALLET_YET)
    if (!owner) return base
    const ready = { ...base, owner, txBase64: assemble(b, owner).txBase64 }
    const { cost, minOut } = await proven(owner, ready)
    return { ...ready, cost, minOut }
  }
  // A pool that moved between the quote and the check fails the simulation, about 1 SOL buy in 20. One whole new quote settles most of them. Nothing has been shown or signed yet.
  return once().catch((e) => {
    if (e instanceof SimulationFailed) return once()
    throw e
  })
}

type Wallet = ReturnType<typeof useMobileWallet>

const storage = createMMKV({ id: 'shelf-buys' })
const KEY = 'orders'

// Text that cannot be read is kept under its own key, never overwritten, and new buys are blocked: an empty list would let the same stock be bought twice.
let damaged = false
function load(): Order[] {
  const raw = storage.getString(KEY)
  if (raw === undefined) return []
  try {
    const orders = JSON.parse(raw) as unknown
    if (Array.isArray(orders)) return orders as Order[]
  } catch {
    // falls through to keep the raw text
  }
  storage.set(KEY + '.unreadable', raw)
  damaged = true
  return []
}

const finished = (o: Order) => o.legs.every((l) => l.status === 'confirmed' || l.status === 'failed')

let saved = load()

// Own store, written before anything is sent: a buy that was open when the app died is found again on the next open.
export const shelfStore: OrderStore = {
  all: () => saved,
  damaged: () => damaged,
  save(order) {
    const next = saved.some((o) => o.id === order.id) ? saved.map((o) => (o.id === order.id ? order : o)) : [order, ...saved]
    // The cap drops only finished orders: one still being confirmed or retried is never forgotten.
    let kept = 0
    saved = next.filter((o) => !finished(o) || ++kept <= MAX_SAVED_BUYS)
    storage.set(KEY, JSON.stringify(saved))
  },
}

trackStore(shelfStore)

// Call on app open: looks again at every single-stock buy that was not finished.
export const resumeShelfBuys = () => resume(shelfStore, chain)

const UNCHECKED = 'Could not check that buying is available in your country, so nothing was signed. Try again.'

// One question, one place. The country picked on the phone is only a setting, so it goes along and can only tighten the
// answer. A clear answer is recorded for every screen; anything else leaves the last one standing.
export async function askCountry(country: string | null) {
  const res = await fetch(SHELF_API_URL + '/api/country' + (country ? `?country=${country}` : ''), { cache: 'no-store', signal: net() }).catch(() => null)
  const body = (await res?.json().catch(() => null)) ?? null
  return { answer: heard(country, res?.status, body), body: body as { issuers?: unknown } | null }
}

// The last question before the wallet: never remembered, and only a clear yes signs. issuers are those of the tokens about
// to be signed: each must be one the service offers here.
export async function assertCountryAllowed(issuers: readonly (string | null | undefined)[]) {
  const { answer, body } = await askCountry(getSpend().country)
  if (answer?.state === 'refused') throw new Error(answer.reason)
  const allowed = answer && body?.issuers
  if (!Array.isArray(allowed)) throw new Error(UNCHECKED)
  if (issuers.some((i) => !i || !allowed.includes(i)))
    throw new Error('This token cannot be bought where you are, so nothing was signed. You can still view and sell holdings.')
}

// How this wallet will be asked for a single buy.
export async function singleBuyWallet(wallet: Wallet, owner: string): Promise<WalletMode> {
  return typeof wallet.signTransactions === 'function' ? walletMode(true, (await walletSupport(wallet, owner)).mode) : walletMode(false, 'none')
}

let busy = false

// Builds the swap, proves it twice (the bytes by position, then the balances by simulation) and against our own price, saves the buy, and only then opens the wallet.
// onWindow gets the time the wallet approval stays open, right before the wallet opens.
export async function executeBuy(
  wallet: Wallet,
  owner: string,
  q: Quote,
  asset: BuyAsset | undefined,
  onWindow?: (untilMs: number, answerBy: number) => void,
): Promise<string> {
  const block = buyBlock(getSpend().country)
  if (block) throw new Error(block)
  if (asset && asset.mint !== q.outputMint) throw new Error(WRONG_TOKEN)
  if (asset) assertKnownMint(asset.company, asset.issuer, q.outputMint)
  if (q.owner !== owner || wallet.account?.address !== owner)
    throw new Error('This quote was made for another wallet than the one connected, so nothing was sent. Review it again.')
  if (busy) throw new Error('A purchase is already running.')
  busy = true
  try {
    assertMainnet(wallet)
    assertReadable(shelfStore)
    try {
      if (await recoverMint(shelfStore, chain, owner, q.outputMint))
        throw new Error('Your earlier purchase of this stock went through after all. Check your wallet. Nothing new was bought.')
    } catch (e) {
      if (e instanceof OrderError) throw new Error(e.message)
      throw e
    }
    if (shelfStore.all().some((o) => o.owner === owner && o.legs.some((l) => l.mint === q.outputMint && inFlight(l))))
      throw new Error('A purchase of this stock is still being confirmed. Wait for it to finish.')
    if (q.inputMint === USDC_MINT ? q.inAmount !== String(q.usdMicros) : q.inputMint !== SOL_MINT)
      throw new Error('This quote is not for what was asked for, so nothing was sent.')
    if (quoteStale(q.at)) throw new Error('This quote is out of date. Get a new one.')
    const impact = Number(q.priceImpactPct) * 100
    if (!(impact <= MAX_IMPACT_PCT))
      throw new Error(`Buying this would move the price ${impact.toFixed(2)}%, over the ${MAX_IMPACT_PCT}% limit, so nothing was bought.`)
    await assertSolPrice(q, asset)
    if (asset) assertShareValue(q, asset)
    if (!q.txBase64) throw new Error('This quote has no purchase to sign, so nothing was sent. Get a new one.')
    // Jupiter's blockhash runs out before a review does, and a node reports no fee for an old one.
    const first = await mainnetRpc
      .getLatestBlockhash({ commitment: 'confirmed' })
      .send({ abortSignal: net() })
      .catch(() => {
        throw new Error('Could not read the network to check this purchase, so nothing was signed. Try again.')
      })
    const { expect, cost, minOut } = await proven(owner, { ...q, txBase64: withBlockhash(q.txBase64, first.value.blockhash) })
    if (minOut !== q.minOut) throw new Error('The least this purchase pays is not what the review showed, so nothing was sent. Get a new quote.')
    assertUnwrapAgreed(cost.unwrapsLamports, q.unwrapOk, q.cost?.unwrapsLamports ?? 0, Error)
    if (feesRoseOver(q.cost ? q.cost.feeLamports + q.cost.rentLamports : NaN, cost.feeLamports + cost.rentLamports))
      throw new FeeRise('Network fees and account rent are now higher than the purchase you approved. Get a new quote.')
    await assertCountryAllowed(asset ? [asset.issuer] : [])
    // The wallet is asked what it supports first: opening it can take a long time, and the time limit is read after.
    // A wallet that can only sign leaves the sending to the app, so leaving the wallet in any way sent nothing. One that signs and sends may have sent when it is closed.
    const signOnly = (await singleBuyWallet(wallet, owner)) === 'sign'
    const read = await mainnetRpc
      .getLatestBlockhash({ commitment: 'confirmed' })
      .send({ abortSignal: net() })
      .catch(() => {
        throw new Error('Could not read the network to set a time limit on your approval, so nothing was signed.')
      })
    const latest = read.value
    expect.txBase64 = withBlockhash(expect.txBase64, latest.blockhash)
    await verifyBuySwap(expect)
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(expect.txBase64))
    // Asked again here: waiting for a busy node can outlast the limit checked at the start.
    if (quoteStale(q.at)) throw new Error('This quote is out of date. Get a new one.')
    const id = `shelf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    const now = Date.now()
    const announce = () => {
      const t = Date.now()
      onWindow?.(t + windowSeconds(BLOCKS_VALID) * 1000, t + APPROVAL_ANSWER_MS)
    }
    const open = (signed?: typeof tx) =>
      startOrder(shelfStore, {
        id,
        week: id,
        owner,
        createdAt: now,
        legs: [
          {
            assetId: q.outputMint,
            name: asset?.name ?? q.outputMint,
            symbol: asset?.symbol ?? '',
            mint: q.outputMint,
            decimals: asset?.decimals ?? 0,
            multiplier: asset?.multiplier ?? null,
            micros: q.usdMicros,
            outAmount: q.outAmount,
            inMint: q.inputMint,
            inAmount: q.inAmount,
            startSlot: Number(read.context.slot),
            signature: signed ? getSignatureFromTransaction(signed) : '',
            lastValidBlockHeight: Number(latest.lastValidBlockHeight),
            tx: signed ? getBase64EncodedWireTransaction(signed) : expect.txBase64,
            status: signed ? 'signed' : 'sent',
            misses: 0,
            walletSent: !signed,
            attempt: 0,
            prevSignatures: [],
            error: null,
            startedAt: now,
            updatedAt: now,
          },
        ],
      })
    if (signOnly) {
      let signed: typeof tx | undefined
      try {
        announce()
        ;[signed] = await withinApproval(wallet.signTransactions([tx]))
      } catch (e) {
        throw new Error(e instanceof ApprovalTimeout ? e.message + ' Nothing was sent.' : walletWords(e, true))
      }
      if (!signed || !sameBytes(signed.messageBytes, tx.messageBytes))
        throw new Error('Your wallet changed the transaction, so nothing was sent.')
      assertSignedByOwner(wallet.account?.address, signed)
      open(signed)
      try {
        expireLate(shelfStore, id, Number(await mainnetRpc.getBlockHeight({ commitment: 'confirmed' }).send({ abortSignal: net() })))
      } catch {
        // The height could not be read: the network refuses an old blockhash.
      }
      if (shelfStore.all().find((o) => o.id === id)?.legs[0].status === 'expired')
        throw new Error('The approval time ran out before your wallet answered. Nothing was sent.')
      await broadcast(shelfStore, chain, id)
      return getSignatureFromTransaction(signed)
    }
    open()
    let sig: Uint8Array | undefined
    try {
      announce()
      ;[sig] = await withinApproval(wallet.signAndSendTransaction([tx], 0n))
    } catch (e) {
      if (e instanceof ApprovalTimeout) throw new Error(e.message + ' Check your wallet before buying again.')
      if (signedNothing(e)) releaseIntents(shelfStore, id, [q.outputMint], walletWords(e))
      throw new Error(walletWords(e))
    }
    const signature = sig ? getBase58Decoder().decode(sig) : ''
    if (!signature) throw new Error('Your wallet did not say if this was sent. Check your wallet before buying again.')
    adoptSignatures(shelfStore, id, [{ assetId: q.outputMint, signature }])
    return signature
  } finally {
    busy = false
  }
}

const sameBytes = (a: ArrayLike<number>, b: ArrayLike<number>) => a.length === b.length && Array.from(a).every((x, i) => x === b[i])

// Watches the saved buy until the chain says how it ended. A signature alone only means the wallet accepted it.
export async function confirmSignature(signature: string): Promise<string> {
  const order = shelfStore.all().find((o) => o.legs.some((l) => l.signature === signature))
  if (!order) throw new Error('This purchase was not saved, so it cannot be checked.')
  const done = await settle(shelfStore, chain, order.id)
  const leg = done?.legs.find((l) => l.signature === signature)
  if (leg?.status === 'confirmed') return 'confirmed'
  if (leg?.status === 'failed') throw new Error(leg.error ?? 'The purchase failed.')
  throw new Error('Not confirmed yet. Check the explorer link before buying again.')
}
