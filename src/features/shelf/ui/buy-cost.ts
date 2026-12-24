import { checkGroundTruth, routeMintsOf, verifyBuySwap } from '@/features/basket/util/verify-swap'
import type { Quote } from '@/features/shelf/util/buy'
import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'

const SWAP = 'https://lite-api.jup.ag/swap/v1/swap'

export interface BuyCost {
  feeLamports: number
  rentLamports: number
  newAccounts: number
}

// Builds the swap the way the buy step does, proves it, and reads the network fee and account rent the network itself reports for it. Nothing is signed.
export async function buyCost(owner: string, q: Quote): Promise<BuyCost> {
  const res = await fetch(SWAP, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      quoteResponse: q,
      userPublicKey: owner,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 20000, priorityLevel: 'medium' } },
    }),
    signal: AbortSignal.timeout(10_000),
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
  return { feeLamports: Number(truth.fee), rentLamports: Number(truth.rent), newAccounts: truth.newAccounts }
}
