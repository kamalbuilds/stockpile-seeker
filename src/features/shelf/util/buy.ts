import { getBase58Decoder, getBase64Encoder, getTransactionDecoder } from '@solana/kit'
import type { useMobileWallet } from '@wallet-ui/react-native-kit'
import { createMMKV } from 'react-native-mmkv'

import { chain } from '@/features/basket/data-access/basket-orders'
import { signedNothing, walletWords } from '@/features/basket/util/buy-basket'
import {
  adoptSignatures,
  isPending,
  releaseIntents,
  resume,
  settle,
  startOrder,
  type Order,
  type OrderStore,
} from '@/features/basket/util/order'
import {
  assertNearReference,
  checkGroundTruth,
  routeMintsOf,
  SWAP_SLIPPAGE_BPS,
  verifyBuySwap,
  withBlockhash,
} from '@/features/basket/util/verify-swap'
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
  return body
}

// USD amount to the input token's base units: USDC is 1:1, SOL is priced off a live Jupiter USDC->SOL quote.
export async function quoteBuy(usdAmount: number, payWith: PayWith, outputMint: string): Promise<Quote> {
  const usdMicros = Math.round(usdAmount * 1e6)
  if (payWith === 'USDC') return { ...(await quote(USDC_MINT, outputMint, BigInt(usdMicros))), usdMicros }
  const solForUsd = await quote(USDC_MINT, SOL_MINT, BigInt(usdMicros))
  return { ...(await quote(SOL_MINT, outputMint, BigInt(solForUsd.outAmount))), usdMicros }
}

type Wallet = ReturnType<typeof useMobileWallet>

const storage = createMMKV({ id: 'shelf-buys' })
const KEY = 'orders'

function load(): Order[] {
  try {
    return JSON.parse(storage.getString(KEY) ?? '[]') as Order[]
  } catch {
    return []
  }
}

let saved = load()

// Own store, written before anything is sent: a buy that was open when the app died is found again on the next open.
export const shelfStore: OrderStore = {
  all: () => saved,
  save(order) {
    saved = (
      saved.some((o) => o.id === order.id) ? saved.map((o) => (o.id === order.id ? order : o)) : [order, ...saved]
    ).slice(0, MAX_SAVED_BUYS)
    storage.set(KEY, JSON.stringify(saved))
  },
}

// Call on app open: looks again at every single-stock buy that was not finished.
export const resumeShelfBuys = () => resume(shelfStore, chain)

let busy = false

// Builds the swap, proves it twice (the bytes by position, then the balances by simulation) and against our own price, saves the buy, and only then opens the wallet.
export async function executeBuy(wallet: Wallet, owner: string, q: Quote, asset?: BuyAsset): Promise<string> {
  if (busy) throw new Error('A purchase is already running.')
  busy = true
  try {
    if (shelfStore.all().some((o) => o.legs.some((l) => l.mint === q.outputMint && isPending(l))))
      throw new Error('A purchase of this stock is still being confirmed. Wait for it to finish.')
    if (asset) {
      const shares = sharesFromRaw(rawUiAmount(q.outAmount, asset.decimals), asset.multiplier)
      if (shares === null) throw new Error('The share size of this stock could not be read, so nothing was bought.')
      assertNearReference(q.usdMicros / 1e6 / shares, asset.reference)
    }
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
    const verified = await verifyBuySwap(expect)
    await checkGroundTruth(expect, verified)
    const latest = await mainnetRpc
      .getLatestBlockhash({ commitment: 'confirmed' })
      .send({ abortSignal: net() })
      .then((r) => r.value)
      .catch(() => {
        throw new Error('Could not read the network to set a time limit on your approval, so nothing was signed.')
      })
    expect.txBase64 = withBlockhash(expect.txBase64, latest.blockhash)
    await verifyBuySwap(expect)
    const tx = getTransactionDecoder().decode(getBase64Encoder().encode(expect.txBase64))
    const id = `shelf-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
    const now = Date.now()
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
          signature: '',
          lastValidBlockHeight: Number(latest.lastValidBlockHeight),
          tx: expect.txBase64,
          status: 'sent',
          misses: 0,
          walletSent: true,
          attempt: 0,
          prevSignatures: [],
          error: null,
          startedAt: now,
          updatedAt: now,
        },
      ],
    })
    let sig: Uint8Array | undefined
    try {
      ;[sig] = await wallet.signAndSendTransaction([tx], BigInt(q.contextSlot ?? 0))
    } catch (e) {
      if (signedNothing(e)) releaseIntents(shelfStore, id, [q.outputMint], walletWords(e))
      throw e
    }
    const signature = sig ? getBase58Decoder().decode(sig) : ''
    if (!signature) throw new Error('Your wallet did not say if this was sent. Check your wallet before buying again.')
    adoptSignatures(shelfStore, id, [{ assetId: q.outputMint, signature }])
    return signature
  } finally {
    busy = false
  }
}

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
