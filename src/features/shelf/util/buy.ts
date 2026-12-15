import { getBase58Decoder, getBase64Encoder, getTransactionDecoder, type Signature } from '@solana/kit'
import type { useMobileWallet } from '@wallet-ui/react-native-kit'

import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'

export const USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const SOL_MINT = 'So11111111111111111111111111111111111111112'
const JUP = 'https://lite-api.jup.ag/swap/v1'

export type PayWith = 'USDC' | 'SOL'

export interface Quote {
  inputMint: string
  inAmount: string
  outAmount: string
  priceImpactPct: string
  contextSlot?: number
  routePlan: { swapInfo: { label: string } }[]
}

async function quote(inputMint: string, outputMint: string, amount: bigint, slippageBps = 100): Promise<Quote> {
  const res = await fetch(`${JUP}/quote?inputMint=${inputMint}&outputMint=${outputMint}&amount=${amount}&slippageBps=${slippageBps}`)
  const body = await res.json()
  if (!res.ok || !body.outAmount) throw new Error(body?.error || 'Jupiter has no route for this token right now')
  return body as Quote
}

// USD amount to the input token's base units: USDC is 1:1, SOL is priced off a live Jupiter USDC->SOL quote.
export async function quoteBuy(usdAmount: number, payWith: PayWith, outputMint: string) {
  const usdcUnits = BigInt(Math.round(usdAmount * 1e6))
  if (payWith === 'USDC') return quote(USDC_MINT, outputMint, usdcUnits)
  const solForUsd = await quote(USDC_MINT, SOL_MINT, usdcUnits, 50)
  return quote(SOL_MINT, outputMint, BigInt(solForUsd.outAmount))
}

type Wallet = ReturnType<typeof useMobileWallet>

export async function executeBuy(wallet: Wallet, owner: string, q: Quote): Promise<string> {
  console.log('[shelf] swap owner', owner)
  const res = await fetch(`${JUP}/swap`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      quoteResponse: q,
      userPublicKey: owner,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 20000, priorityLevel: 'medium' } },
    }),
  })
  const body = await res.json()
  if (!res.ok || !body.swapTransaction) throw new Error(body?.error || 'Jupiter could not build the swap')
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(body.swapTransaction))
  const [sig] = await wallet.signAndSendTransaction([tx], BigInt(q.contextSlot ?? 0))
  const signature = getBase58Decoder().decode(sig)
  if (!signature) throw new Error('Wallet returned no signature')
  return signature
}

// Polls mainnet until the swap lands or fails; a signature alone only means the wallet accepted it.
export async function confirmSignature(signature: string, timeoutMs = 60_000) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    const { value } = await mainnetRpc.getSignatureStatuses([signature as Signature]).send()
    const st = value[0]
    if (st?.err) throw new Error('Swap failed onchain: ' + JSON.stringify(st.err))
    if (st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized') return st.confirmationStatus
    await new Promise((r) => setTimeout(r, 1500))
  }
  throw new Error('Not confirmed after 60s. Check the explorer link before retrying.')
}
