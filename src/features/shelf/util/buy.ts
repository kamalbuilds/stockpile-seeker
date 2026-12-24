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
import {
  assertMainnet,
  BLOCKS_VALID,
  FeeRise,
  feesRoseOver,
  signedNothing,
  walletSupport,
  walletWords,
} from '@/features/basket/util/buy-basket'
import {
  adoptSignatures,
  assertReadable,
  broadcast,
  isPending,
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
  SWAP_SLIPPAGE_BPS,
  verifyBuySwap,
  withBlockhash,
} from '@/features/basket/util/verify-swap'
import { windowSeconds } from '@/features/sell/util/sell-math'
import { rawUiAmount, sharesFromRaw } from '@/features/shelf/util/shares'
import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const SOL_MINT = 'So11111111111111111111111111111111111111112'
const JUP = 'https://lite-api.jup.ag/swap/v1'
const NET_TIMEOUT_MS = 10_000
const MAX_SAVED_BUYS = 50

export type PayWith = 'USDC' | 'SOL'

export interface Quote {
  inputMint: string
  outputMint: string
  inAmount: string
  outAmount: string
  priceImpactPct: string
  contextSlot?: number
  routePlan: { swapInfo: { label: string; inputMint?: string; outputMint?: string } }[]
  // The dollar amount the person asked to spend, in millionths.
  usdMicros: number
  // What the network itself reports for the proven swap, read when the quote was made for a wallet. executeBuy refuses a buy whose fee plus rent rose a fifth past it.
  cost?: BuyCost
}

export interface BuyCost {
  feeLamports: number
  rentLamports: number
  newAccounts: number
}

// What the screen knows about the company: the name for the saved record, and the price per share from our own service to hold the quote to.
export interface BuyAsset {
  name: string
  symbol: string
  decimals: number
  multiplier: number | null
  reference: number | null
}

const net = () => AbortSignal.timeout(NET_TIMEOUT_MS)

async function quote(inputMint: string, outputMint: string, amount: bigint): Promise<Omit<Quote, 'usdMicros'>> {
  const res = await fetch(
    `${JUP}/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=${SWAP_SLIPPAGE_BPS}`,
    { signal: net() },
  )
  const body = await res.json()
  if (!res.ok || !body.outAmount) throw new Error(body?.error || 'Jupiter has no route for this token right now')
  assertQuoteMatches(body, { inputMint, outputMint, amount })
  return body
}

// What this buy takes from the wallet, as the screen shows it: dollars of USDC, or the SOL amount.
export const amountPaid = (q: Pick<Quote, 'inputMint' | 'inAmount'>) =>
  q.inputMint === SOL_MINT ? `${Number(q.inAmount) / 1e9} SOL` : `$${(Number(q.inAmount) / 1e6).toFixed(2)} USDC`

// Builds the swap for this quote and proves it twice: the bytes by position, then the balances by simulation. Nothing is signed.
async function proven(owner: string, q: Quote) {
  const res = await fetch(`${JUP}/swap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      quoteResponse: q,
      userPublicKey: owner,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 20000, priorityLevel: 'medium' } },
    }),
    signal: net(),
  })
  const body = await res.json()
  if (!res.ok || !body.swapTransaction) throw new Error(body?.error || 'Jupiter could not build the swap')
  const expect = {
    owner,
    inMint: q.inputMint,
    outMint: q.outputMint,
    micros: BigInt(q.inAmount),
    outAmount: q.outAmount,
    routeMints: routeMintsOf(q),
    txBase64: body.swapTransaction as string,
    rpc: mainnetRpc,
  }
  const truth = await checkGroundTruth(expect, await verifyBuySwap(expect))
  return { expect, cost: { feeLamports: Number(truth.fee), rentLamports: Number(truth.rent), newAccounts: truth.newAccounts } }
}

// USD amount to the input token's base units: USDC is 1:1, SOL is priced off a live Jupiter USDC->SOL quote.
// With the wallet's owner the swap is built and proven now, and its real fee and rent come back on the quote.
export async function quoteBuy(usdAmount: number, payWith: PayWith, outputMint: string, owner?: string): Promise<Quote> {
  const usdMicros = Math.round(usdAmount * 1e6)
  const base =
    payWith === 'USDC'
      ? { ...(await quote(USDC_MINT, outputMint, BigInt(usdMicros))), usdMicros }
      : { ...(await quote(SOL_MINT, outputMint, BigInt((await quote(USDC_MINT, SOL_MINT, BigInt(usdMicros))).outAmount))), usdMicros }
  return owner ? { ...base, cost: (await proven(owner, base)).cost } : base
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

let busy = false

// Builds the swap, proves it twice (the bytes by position, then the balances by simulation) and against our own price, saves the buy, and only then opens the wallet.
// onWindow gets the time the wallet approval stays open, right before the wallet opens.
export async function executeBuy(
  wallet: Wallet,
  owner: string,
  q: Quote,
  asset: BuyAsset | undefined,
  onWindow?: (untilMs: number) => void,
): Promise<string> {
  if (busy) throw new Error('A purchase is already running.')
  busy = true
  try {
    assertMainnet(wallet)
    assertReadable(shelfStore)
    if (shelfStore.all().some((o) => o.legs.some((l) => l.mint === q.outputMint && isPending(l))))
      throw new Error('A purchase of this stock is still being confirmed. Wait for it to finish.')
    if (q.inputMint === USDC_MINT ? q.inAmount !== String(q.usdMicros) : q.inputMint !== SOL_MINT)
      throw new Error('This quote is not for what was asked for, so nothing was sent.')
    if (asset) {
      const shares = sharesFromRaw(rawUiAmount(q.outAmount, asset.decimals), asset.multiplier)
      if (shares === null) throw new Error('The share size of this stock could not be read, so nothing was bought.')
      assertNearReference(q.usdMicros / 1e6 / shares, asset.reference)
    }
    const { expect, cost } = await proven(owner, q)
    if (q.cost && feesRoseOver(q.cost.feeLamports + q.cost.rentLamports, cost.feeLamports + cost.rentLamports))
      throw new FeeRise('Network fees and account rent are now higher than the purchase you approved. Get a new quote.')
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
    const id = `shelf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    const now = Date.now()
    // A wallet that can only sign leaves the sending to the app, so leaving the wallet in any way sent nothing. One that signs and sends may have sent when it is closed.
    const signOnly = typeof wallet.signTransactions === 'function' && (await walletSupport(wallet, owner)).mode === 'sign'
    const announce = () => onWindow?.(Date.now() + windowSeconds(BLOCKS_VALID) * 1000)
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
        ;[signed] = await wallet.signTransactions([tx])
      } catch (e) {
        throw new Error(walletWords(e, true))
      }
      if (!signed || !sameBytes(signed.messageBytes, tx.messageBytes))
        throw new Error('Your wallet changed the transaction, so nothing was sent.')
      open(signed)
      await broadcast(shelfStore, chain, id)
      return getSignatureFromTransaction(signed)
    }
    open()
    let sig: Uint8Array | undefined
    try {
      announce()
      ;[sig] = await wallet.signAndSendTransaction([tx], BigInt(q.contextSlot ?? 0))
    } catch (e) {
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
  if (leg?.status === 'failed') throw new Error('Swap failed onchain: ' + (leg.error ?? 'no reason given'))
  throw new Error('Not confirmed yet. Check the explorer link before buying again.')
}
