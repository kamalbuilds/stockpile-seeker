import {
  address,
  decompileTransactionMessageFetchingLookupTables,
  getAddressEncoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getProgramDerivedAddress,
  getTransactionDecoder,
} from '@solana/kit'

export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const SWAP_SLIPPAGE_BPS = 100
// Jupiter is asked for at most 20_000 lamports of priority fee. Anything over this is not what was asked for.
export const MAX_PRIORITY_LAMPORTS = 50_000

const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111'
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
const JUPITER = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
const WSOL = 'So11111111111111111111111111111111111111112'
const ROUTE = [0xe5, 0x17, 0xcb, 0x97, 0x7a, 0xe3, 0xad, 0x2a]

export class SwapVerifyError extends Error {}

type Rpc = Parameters<typeof decompileTransactionMessageFetchingLookupTables>[1]

export interface SwapExpectation {
  txBase64: string
  owner: string
  outMint: string
  micros: number
  outAmount: string
  rpc: Rpc
}

export interface VerifiedSwap {
  ataCreates: string[]
  priorityLamports: number
}

export async function ataAddress(owner: string, tokenProgram: string, mint: string): Promise<string> {
  const enc = getAddressEncoder()
  const [pda] = await getProgramDerivedAddress({
    programAddress: address(ATA_PROGRAM),
    seeds: [enc.encode(address(owner)), enc.encode(address(tokenProgram)), enc.encode(address(mint))],
  })
  return pda
}

const u = (d: ArrayLike<number>, at: number, len: number) => {
  let v = 0n
  for (let i = len - 1; i >= 0; i--) v = (v << 8n) | BigInt(d[at + i])
  return v
}

const bad = (why: string): never => {
  throw new SwapVerifyError('The swap Jupiter built was refused: ' + why)
}

// The wallet signs only what this accepts: one spend of exactly the leg's USDC, into the owner's own token account, nothing else.
export async function verifyBuySwap(x: SwapExpectation): Promise<VerifiedSwap> {
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(x.txBase64))
  const signers = Object.keys(tx.signatures)
  if (signers.length !== 1 || signers[0] !== x.owner) bad('it needs a signature from someone other than you')
  const compiled = getCompiledTransactionMessageDecoder().decode(tx.messageBytes)
  const msg = await decompileTransactionMessageFetchingLookupTables(compiled, x.rpc)
  if (msg.feePayer.address !== x.owner) bad('the fee payer is not your wallet')

  const ataCreates: string[] = []
  let limit: bigint | null = null
  let price: bigint | null = null
  let route = 0
  const wanted = new Set([x.outMint, USDC, WSOL])
  const inbound = [await ataAddress(x.owner, TOKEN, USDC)]
  const outbound = [await ataAddress(x.owner, TOKEN, x.outMint), await ataAddress(x.owner, TOKEN_2022, x.outMint)]

  for (const ix of msg.instructions) {
    const data = ix.data ?? new Uint8Array()
    const accounts = ix.accounts ?? []
    if (ix.programAddress === COMPUTE_BUDGET) {
      if (data[0] === 2 && data.length === 5) limit = u(data, 1, 4)
      else if (data[0] === 3 && data.length === 9) price = u(data, 1, 8)
      else bad('it has a compute budget instruction it should not have')
    } else if (ix.programAddress === ATA_PROGRAM) {
      const [payer, ata, wallet, mint, , program] = accounts.map((a) => a.address as string)
      if (data.length !== 1 || data[0] > 1 || accounts.length < 6) bad('it has an unknown token account instruction')
      if (payer !== x.owner || wallet !== x.owner) bad('it creates a token account for someone else')
      if (!wanted.has(mint) || (program !== TOKEN && program !== TOKEN_2022) || (mint === WSOL && program !== TOKEN))
        bad('it creates an account for an unexpected token')
      if (ata !== (await ataAddress(x.owner, program, mint))) bad('it creates an account at the wrong address')
      ataCreates.push(ata)
    } else if (ix.programAddress === TOKEN) {
      // Jupiter wraps through a temporary wSOL account it created itself and closes it back to the owner.
      const [account, destination, authority] = accounts.map((a) => a.address as string)
      if (data.length !== 1 || data[0] !== 9 || accounts.length < 3)
        bad('it has a token instruction it should not have')
      if (!ataCreates.includes(account) || destination !== x.owner || authority !== x.owner)
        bad('it closes an account it did not create or pays out to someone else')
    } else if (ix.programAddress === JUPITER) {
      route++
      if (data.length < 27 || ROUTE.some((b, i) => data[i] !== b)) bad('it is not a plain Jupiter route')
      if (accounts.length < 6 || accounts[1].address !== x.owner) bad('the route does not spend from your wallet')
      if (
        !inbound.includes(accounts[2].address) ||
        !outbound.includes(accounts[3].address) ||
        accounts[5].address !== x.outMint
      ) {
        bad('the route does not pay USDC from your account into your own account for this stock')
      }
      const n = data.length
      if (u(data, n - 19, 8) !== BigInt(x.micros)) bad('it spends a different amount than the basket leg')
      if (u(data, n - 11, 8) !== BigInt(x.outAmount)) bad('it returns a different amount than the quote')
      if (Number(u(data, n - 3, 2)) !== SWAP_SLIPPAGE_BPS) bad('its slippage is not what was asked for')
      if (data[n - 1] !== 0) bad('it takes a platform fee')
    } else {
      bad('it calls a program it should not call')
    }
  }
  if (route !== 1) bad('it has ' + route + ' swap instructions instead of one')
  if (price !== null && limit === null) bad('it sets a priority fee with no compute limit')
  const priorityLamports = price === null || limit === null ? 0 : Number((price * limit + 999_999n) / 1_000_000n)
  if (priorityLamports > MAX_PRIORITY_LAMPORTS)
    bad('its priority fee is ' + priorityLamports + ' lamports, over the ' + MAX_PRIORITY_LAMPORTS + ' limit')
  return { ataCreates, priorityLamports }
}
