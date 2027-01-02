import type { Address } from '@solana/kit'

import { ataAddress } from '@/features/basket/util/verify-swap'
import { shelfApi } from '@/features/shelf/data-access/shelf-api'
import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'

import { readMint } from '../util/sell-math'

export class SellError extends Error {}

// Every call out of the app ends after this long, so a stalled connection cannot hold a sale.
const NET_MS = 10_000

export interface Holding {
  mint: string
  program: string
  decimals: number
  multiplier: number | null
  balance: bigint
  frozen: boolean
}

interface Parsed {
  value: { owner: string; data: { parsed: unknown } } | null
}

const read = (account: string) =>
  mainnetRpc
    .getAccountInfo(account as Address, { encoding: 'jsonParsed', commitment: 'confirmed' })
    .send({ abortSignal: AbortSignal.timeout(NET_MS) }) as unknown as Promise<Parsed>

// The exact raw balance of the owner's token account for this mint, straight from chain. Zero when the account does not exist.
export async function readBalance(owner: string, mint: string, program: string): Promise<{ balance: bigint; frozen: boolean }> {
  const acc = await read(await ataAddress(owner, program, mint))
  if (!acc.value) return { balance: 0n, frozen: false }
  const info = (acc.value.data.parsed as { info?: { state?: unknown; tokenAmount?: { amount?: unknown } } } | null)?.info
  const amount = info?.tokenAmount?.amount
  if (typeof amount !== 'string' || !/^\d+$/.test(amount)) throw new SellError('Could not read your balance of this token.')
  return { balance: BigInt(amount), frozen: info?.state === 'frozen' }
}

// Everything a sale needs from chain alone: what the token is, its share multiplier, and what the wallet holds of it.
export async function readHolding(owner: string, mint: string): Promise<Holding> {
  let acc: Parsed
  try {
    acc = await read(mint)
  } catch {
    throw new SellError('Could not reach Solana to read this token. Check your connection and try again.')
  }
  const info = acc.value ? readMint((acc.value.data as { parsed?: unknown }).parsed, Date.now() / 1000) : null
  if (!acc.value || !info) throw new SellError('This address is not a token on Solana.')
  try {
    return { mint, program: acc.value.owner, ...info, ...(await readBalance(owner, mint, acc.value.owner)) }
  } catch (e) {
    if (e instanceof SellError) throw e
    throw new SellError('Could not reach Solana to read your balance. Check your connection and try again.')
  }
}

export interface Reference {
  assetId: string | null
  name: string | null
  symbol: string | null
  price: number | null
  // SOL in dollars, to show the fee. Never asked of Jupiter: that would spend a place the sale itself needs.
  solPrice?: number | null
}

const NONE: Reference = { assetId: null, name: null, symbol: null, price: null }

// The price per share to judge a sale against. It comes from our API and is the only thing here that does: when it is missing the sale still works.
export async function readReference(owner: string, mint: string, id: string | null): Promise<Reference> {
  try {
    const late = new Promise<never>((_, no) => setTimeout(() => no(new SellError('The price service took too long.')), NET_MS))
    const assetId = id ?? (await Promise.race([shelfApi.wallet(owner, [mint]), late])).holdings.find((h) => h.mint === mint)?.assetId ?? null
    if (!assetId) return NONE
    const a = await Promise.race([shelfApi.asset(assetId), late])
    return { assetId, name: a.name, symbol: a.symbol, price: a.reference.price, solPrice: a.solReference?.price ?? null }
  } catch {
    return NONE
  }
}
