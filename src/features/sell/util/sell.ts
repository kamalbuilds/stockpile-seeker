import type { Address } from '@solana/kit'

import { chain } from '@/features/basket/data-access/basket-orders'
import { APPROVAL_ANSWER_MS, assertUnwrapAgreed, BasketError, FEES_ROSE, feesRoseOver, legOf, quoteStale, signAndRecord, walletSupport, type BuiltLeg, type LegSpec, type Wallet } from '@/features/basket/util/buy-basket'
import { askJupiter, assemble, type JupBuild } from '@/features/basket/util/jupiter'
import { broadcast, releaseIntents, retryableLegs, startOrder, type Order } from '@/features/basket/util/order'
import {
  assertQuoteMatches,
  routeMintsOf,
  checkGroundTruth,
  SimulationFailed,
  USDC,
  verifyBuySwap,
  withBlockhash,
  type SwapExpectation,
} from '@/features/basket/util/verify-swap'
import { rawUiAmount, sharesFromRaw } from '@/features/shelf/util/shares'
import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'

import { readHolding, SellError, type Reference } from '../data-access/holding'
import { getSells, openSales, sellStore, settleSell } from '../data-access/sell-orders'
import { signOnlyProven } from './sell-gate'
import { hasPendingSale, judgeQuote, lossPct, rawForDollars, rawForPercent, windowSeconds } from './sell-math'

// Every call out of the app ends after this long, so a stalled connection cannot hold a sale.
const NET_MS = 10_000
const stop = () => AbortSignal.timeout(NET_MS)
// A quote older than this is never signed: the prices behind it have moved.
const MAX_QUOTE_AGE_MS = 45_000
// A dollar target is met when the quote lands within this many thousandths above it.
const TARGET_BAND = 5n

// Jupiter has no route for this token right now.
export class NoRoute extends SellError {}
// Same code as the basket and single-buy fee rise, so one test of the code covers the three.
export class SaleFeeRise extends SellError {
  readonly code = FEES_ROSE
}

const usd = (micros: bigint | number) => '$' + (Number(micros) / 1e6).toFixed(2)

export type Portion = { kind: 'percent'; percent: number } | { kind: 'dollars'; micros: bigint }

// The price and the swap in one answer, for a token the wallet sells.
async function jupBuild(inputMint: string, amount: bigint, owner: string): Promise<JupBuild> {
  const { status, body } = await askJupiter({ amount, inputMint, outputMint: USDC, taker: owner }).catch((e: unknown) => {
    throw new SellError(e instanceof Error ? e.message : 'Could not reach Jupiter. Check your connection and try again.')
  })
  const verdict = judgeQuote(status, body)
  if (verdict === 'no-route') throw new NoRoute('There is no route to sell this token for USDC right now.')
  if (verdict !== 'ok') throw new SellError((body as { error?: string } | null)?.error || 'Jupiter refused this quote.')
  try {
    assertQuoteMatches(body as JupBuild, { inputMint, outputMint: USDC, amount })
  } catch {
    throw new SellError('Jupiter returned a quote that does not match this sale.')
  }
  return body as JupBuild
}

type Want = SwapExpectation & { rpc: typeof mainnetRpc }

// The sale as it was reviewed: one built swap, and what its bytes and its simulation say.
interface Prepared {
  want: Want
  rawIn: bigint
  outAmount: bigint
  // The least the signed bytes allow the sale to pay, read from those bytes and never from Jupiter's own field.
  minOut: bigint
  txBase64: string
  lastValidBlockHeight: number
  feeLamports: number
  rentLamports: number
  newAccounts: number
  unwrapsLamports: number
  // The chain slot the blockhash was read at: the wallet's history is searched back to here.
  startSlot?: number
}

const wantOf = (q: Pick<SaleQuote, 'owner' | 'mint' | 'rawIn' | 'outAmount' | 'routeMints'>, txBase64: string): Want => ({
  txBase64,
  owner: q.owner,
  inMint: q.mint,
  outMint: USDC,
  micros: q.rawIn,
  outAmount: q.outAmount.toString(),
  routeMints: q.routeMints,
  rpc: mainnetRpc,
})

// The one place a sale meets the engine's checks. The static check reads the route bytes front to back; the ground truth simulates the
// exact bytes and reads the owner's balances before and after, fee and rent included. Either one failing refuses the sale.
async function prove(want: Want, rawIn: bigint): Promise<Prepared> {
  const verified = await verifyBuySwap(want)
  const truth = await checkGroundTruth(want, verified)
  return {
    want,
    rawIn,
    outAmount: BigInt(want.outAmount),
    minOut: verified.minOut,
    txBase64: want.txBase64,
    lastValidBlockHeight: 0,
    feeLamports: Number(truth.fee),
    rentLamports: Number(truth.rent),
    newAccounts: truth.newAccounts,
    unwrapsLamports: Number(truth.unwrapped),
  }
}

// The reviewed sale itself, proven again as the chain stands now. Jupiter is not asked again, so the least it pays is the minimum the person read.
// Jupiter's blockhash runs out before a review does, and a node reports no fee for an old one, so a fresh one goes in first.
async function proveReviewed(q: SaleQuote): Promise<Prepared> {
  const { value } = await mainnetRpc.getLatestBlockhash({ commitment: 'confirmed' }).send({ abortSignal: stop() })
  const prep = await prove(wantOf(q, withBlockhash(q.txBase64, value.blockhash)), q.rawIn).catch((e: unknown) => {
    throw e instanceof SimulationFailed ? new SellError('This sale would fail right now, most often because the price moved. Nothing was sold. Review the sale again.') : e
  })
  if (prep.minOut !== q.minOut) throw new SellError('The least this sale pays is not the minimum you reviewed, so nothing was sold. Review the sale again.')
  return prep
}

// One fresh confirmed blockhash on the sale, read right before the wallet opens. Returns the sale with its real expiry and tells the screen when the approval window closes.
async function freshen(prep: Prepared, onWindow?: (untilMs: number, answerBy: number) => void): Promise<Prepared> {
  const [bh, height] = await Promise.all([
    mainnetRpc.getLatestBlockhash({ commitment: 'confirmed' }).send({ abortSignal: stop() }),
    mainnetRpc.getBlockHeight({ commitment: 'confirmed' }).send({ abortSignal: stop() }),
  ])
  const limit = Number(bh.value.lastValidBlockHeight)
  const left = limit - Number(height)
  if (!(left > 0)) throw new SellError('Solana gave a blockhash that is already used up. Try again.')
  const now = Date.now()
  onWindow?.(now + windowSeconds(left) * 1000, now + APPROVAL_ANSWER_MS)
  const txBase64 = withBlockhash(prep.txBase64, bh.value.blockhash)
  return { ...prep, txBase64, lastValidBlockHeight: limit, startSlot: Number(bh.context.slot), want: { ...prep.want, txBase64 } }
}

// A signed sale already past its limit can never land: record it as expired and send nothing.
async function dropIfLate(id: string, limit: number) {
  const height = await mainnetRpc
    .getBlockHeight({ commitment: 'confirmed' })
    .send({ abortSignal: stop() })
    .then(Number, () => null)
  if (height === null || height <= limit) return false
  const order = sellStore.all().find((o) => o.id === id)
  if (order)
    sellStore.save({
      ...order,
      legs: order.legs.map((l) => ({ ...l, status: 'expired' as const, error: 'Not approved in time', updatedAt: Date.now() })),
    })
  return true
}

async function solBalance(owner: string): Promise<number> {
  return Number((await mainnetRpc.getBalance(owner as Address, { commitment: 'confirmed' }).send({ abortSignal: stop() })).value)
}

function assertCanPay(lamports: number, need: number) {
  if (lamports < need)
    throw new SellError(
      `You need ${(need / 1e9).toFixed(5)} SOL for the network fee and account rent and have ${(lamports / 1e9).toFixed(5)}.`,
    )
}

// A sale hands its signed transaction back before anything is sent. A wallet that signs and sends in one step cannot be recorded first.
async function sellSupport(wallet: Wallet, owner: string) {
  const s = await walletSupport(wallet, owner)
  if (s.mode === 'none') throw new SellError('Your wallet cannot sign transactions, so it cannot sell.')
  if (s.mode === 'signAndSend')
    throw new SellError('Your wallet signs and sends in one step. Selling needs a wallet that hands back the signed sale first.')
  return s
}

// A sale that expired may still have landed late: the chain is read again before the token can be sold a second time.
// Per wallet: another wallet on the phone holding the same token is neither locked nor locking.
async function assertNoPending(owner: string, mint: string) {
  const expired = getSells().filter((o) => o.owner === owner && o.legs.some((l) => l.mint === mint && l.status === 'expired'))
  try {
    for (const o of expired) await retryableLegs(sellStore, chain, o.id)
  } catch {
    throw new SellError('Could not check your earlier sale of this token. Try again.')
  }
  if (hasPendingSale(getSells(), mint, owner)) throw new SellError('A sale of this token is already in progress. Wait for it to finish.')
}

export interface SaleQuote {
  owner: string
  mint: string
  name: string
  symbol: string
  decimals: number
  multiplier: number | null
  balance: bigint
  rawIn: bigint
  all: boolean
  shares: number | null
  outAmount: bigint
  // The least the reviewed swap can pay. The wallet is asked to sign exactly that swap.
  minOut: bigint
  txBase64: string
  routeMints: string[]
  priceImpactPct: number | null
  referencePrice: number | null
  lossPct: number | null
  feeLamports: number
  rentLamports: number
  newAccounts: number
  // Wrapped SOL the wallet already held that this sale turns into plain SOL. The sale runs only once the person has seen it and unwrapOk is set.
  unwrapsLamports: number
  unwrapOk?: boolean
  solUsdMicros: number | null
  lamports: number
  at: number
}

const short = (mint: string) => mint.slice(0, 4) + '...' + mint.slice(-4)

// Reads the exact raw balance from chain, sizes the sale in raw units, then prices, builds, verifies and dry-runs it.
export async function quoteSale(owner: string, mint: string, ref: Reference, portion: Portion, wallet: Wallet): Promise<SaleQuote> {
  if (mint === USDC) throw new SellError('USDC is the dollars a sale pays out in. There is nothing to sell.')
  await sellSupport(wallet, owner)
  await assertNoPending(owner, mint)
  const hold = await readHolding(owner, mint)
  if (hold.balance === 0n) throw new SellError('You hold none of this token in this wallet.')
  if (hold.frozen) throw new SellError('This token account is frozen by its issuer, so it cannot be sold.')

  let rawIn: bigint
  let sized: JupBuild | undefined
  let at = 0
  const price = async (amount: bigint) => {
    const b = await jupBuild(mint, amount, owner)
    at = Date.now()
    return b
  }
  if (portion.kind === 'percent') {
    rawIn = rawForPercent(hold.balance, portion.percent)
    if (rawIn === 0n) throw new SellError('That is too small a part of what you hold. Choose a larger part or All.')
  } else {
    const target = portion.micros
    const everything = await price(hold.balance)
    const worth = BigInt(everything.outAmount)
    if (worth < target)
      throw new SellError(`You hold about ${usd(worth)} of this, less than ${usd(target)}. Choose All to sell everything.`)
    rawIn = rawForDollars(target, { inRaw: hold.balance, outMicros: worth }) as bigint
    if (rawIn > hold.balance) rawIn = hold.balance
    if (rawIn === hold.balance) sized = everything
    for (let i = 0; i < 3; i++) {
      if (sized?.inAmount !== rawIn.toString()) sized = await price(rawIn)
      const out = BigInt(sized.outAmount)
      if (out >= target && out * 1000n <= target * (1000n + TARGET_BAND)) break
      const next = rawForDollars(target, { inRaw: rawIn, outMicros: out })
      if (next === null || next === rawIn || (next > hold.balance && rawIn === hold.balance)) break
      rawIn = next > hold.balance ? hold.balance : next
    }
  }

  const once = async (q: JupBuild) => {
    const routeMints = routeMintsOf(q)
    const { txBase64 } = assemble(q, owner)
    return { prep: await prove(wantOf({ owner, mint, rawIn, outAmount: BigInt(q.outAmount), routeMints }, txBase64), rawIn), q, routeMints, txBase64 }
  }
  // One new quote settles most sales that fail within seconds of being built. Nothing has been shown yet.
  const { prep, q, routeMints, txBase64 } = await once(sized?.inAmount === rawIn.toString() ? sized : await price(rawIn)).catch(async (e: unknown) => {
    if (e instanceof SimulationFailed) return once(await price(rawIn))
    throw e
  })
  const impact = Number(q.priceImpactPct) * 100
  const shares = sharesFromRaw(rawUiAmount(rawIn, hold.decimals), hold.multiplier)
  const lamports = await solBalance(owner)
  return {
    owner,
    mint,
    name: ref.name ?? ref.symbol ?? short(mint),
    symbol: ref.symbol ?? '',
    decimals: hold.decimals,
    multiplier: hold.multiplier,
    balance: hold.balance,
    rawIn,
    all: rawIn === hold.balance,
    shares,
    outAmount: prep.outAmount,
    minOut: prep.minOut,
    txBase64,
    routeMints,
    priceImpactPct: Number.isFinite(impact) ? impact : null,
    referencePrice: ref.price,
    lossPct: lossPct(ref.price, shares, prep.outAmount),
    feeLamports: prep.feeLamports,
    rentLamports: prep.rentLamports,
    newAccounts: prep.newAccounts,
    unwrapsLamports: prep.unwrapsLamports,
    solUsdMicros: ref.solPrice && ref.solPrice > 0 ? Math.round(ref.solPrice * 1e6) : null,
    lamports,
    at,
  }
}

let busy = false

// Proves the reviewed sale again, asks the wallet, writes the signed sale to disk, then sends it. A refusal by the verifier or the wallet leaves nothing behind.
export async function sellToken(quoted: SaleQuote, wallet: Wallet, onWindow?: (untilMs: number, answerBy: number) => void): Promise<Order> {
  if (busy) throw new SellError('A sale is already running.')
  busy = true
  try {
    if (quoteStale(quoted.at, MAX_QUOTE_AGE_MS)) throw new SellError('This quote is out of date. Review the sale again.')
    if (wallet.account?.address !== quoted.owner) throw new SellError('The connected wallet is not the one this sale was made for.')
    const support = await sellSupport(wallet, quoted.owner)
    await assertNoPending(quoted.owner, quoted.mint)
    const hold = await readHolding(quoted.owner, quoted.mint)
    if (hold.frozen) throw new SellError('This token account is frozen by its issuer, so it cannot be sold.')
    if (hold.balance !== quoted.balance || hold.multiplier !== quoted.multiplier)
      throw new SellError('What you hold changed since you looked. Review the sale again.')
    const id = `sell-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    openSales.add(id)
    const order = await signOnlyProven<Prepared, Order>({
      check: async () => {
        const prep = await proveReviewed(quoted)
        assertUnwrapAgreed(prep.unwrapsLamports, quoted.unwrapOk, quoted.unwrapsLamports, SellError)
        if (feesRoseOver(quoted.feeLamports + quoted.rentLamports, prep.feeLamports + prep.rentLamports))
          throw new SaleFeeRise('Network fees and account rent are now higher than the sale you approved. Review the sale again.')
        assertCanPay(await solBalance(quoted.owner), prep.feeLamports + prep.rentLamports)
        return prep
      },
      freshen: (prep) => freshen(prep, onWindow),
      recheck: async (prep) => void (await verifyBuySwap(prep.want)),
      sign: async (prep) => {
        // The multiplier in the spec is a placeholder: commit writes the real one, which may be unknown (null).
        const spec: LegSpec = {
          assetId: quoted.mint,
          kind: 'company',
          name: quoted.name,
          symbol: quoted.symbol,
          image: null,
          mint: quoted.mint,
          decimals: quoted.decimals,
          multiplier: quoted.multiplier ?? 0,
          micros: Number(prep.outAmount),
        }
        const built: BuiltLeg = {
          spec,
          outAmount: quoted.rawIn.toString(),
          txBase64: prep.txBase64,
          lastValidBlockHeight: prep.lastValidBlockHeight,
          startSlot: prep.startSlot,
        }
        // The record is on disk before the wallet opens, as an unsigned intent that blocks a second sale of this token. The signed sale replaces it before anything is sent.
        const record: Order = {
          id,
          week: id,
          owner: quoted.owner,
          createdAt: Date.now(),
          legs: [{ ...legOf(built, { status: 'sent', signature: '', walletSent: true, side: 'sell' }), multiplier: quoted.multiplier }],
        }
        startOrder(sellStore, record)
        try {
          await signAndRecord(wallet, support, id, [built], (legs) =>
            sellStore.save({ ...record, legs: legs.map((l) => ({ ...l, side: 'sell' as const, multiplier: quoted.multiplier })) }),
            sellStore,
            {
              beforeWallet: () => {
                // A BasketError, so that the engine passes it on as it is: the wallet never opened and is not to blame.
                if (quoteStale(quoted.at, MAX_QUOTE_AGE_MS)) throw new BasketError('This quote is out of date. Review the sale again.')
              },
            },
          )
        } catch (e) {
          releaseIntents(sellStore, id, [quoted.mint], e instanceof Error ? e.message : 'The wallet did not sign.')
          throw e
        }
        if (getSells().find((o) => o.id === id)?.legs[0].status !== 'signed') throw new SellError('Nothing was signed, so nothing was sold.')
        if (await dropIfLate(id, prep.lastValidBlockHeight))
          throw new SellError('Your wallet took too long, so the sale was not sent. Nothing was sold. Try again.')
        // The signed sale is on disk. A send or storage error from here on does not mean it failed: it is sent again from the record, and the chain says how it ended.
        await broadcast(sellStore, chain, id).catch(() => undefined)
        void settleSell(id).catch(() => undefined)
        return getSells().find((o) => o.id === id) ?? record
      },
    })
    return order
  } finally {
    busy = false
    openSales.clear()
  }
}
