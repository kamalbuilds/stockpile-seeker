import {
  AccountRole,
  address,
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createTransactionMessage,
  getBase58Decoder,
  getBase64EncodedWireTransaction,
  getBase64Encoder,
  getTransactionEncoder,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  type Blockhash,
  type Instruction,
} from '@solana/kit'
import { atom } from 'nanostores'

import { judgeQuote } from '@/features/sell/util/sell-math'
import { BUILT_IN, loadConfig } from '@/features/shelf/data-access/app-config'

import { MAX_PRIORITY_LAMPORTS, SWAP_SLIPPAGE_BPS, SwapVerifyError } from './verify-swap'

// Every call this app makes to Jupiter goes through this file: one GET /build answers with the price and the instructions of the swap.

const NET_MS = 10_000
// How long one question waits for a place, and how far apart phones that were refused together come back. Modelled for up to twenty phones behind one address.
const PATIENCE_MS = 30_000
const SPREAD_MS = 3_000
// Jupiter counts over ten seconds without a key, so a longer wait than this is not believed.
const MAX_WAIT_MS = 12_000

/** Jupiter gave no usable answer: not reached, too slow, or failing. Like every other stop it says nothing about any token, so no leg may be dropped for it. */
export class JupiterDown extends Error {}
/** Jupiter is refusing this connection for now. */
export class JupiterBusy extends JupiterDown {
  constructor() {
    super('Jupiter is limiting price checks from your connection right now, so nothing was bought or sold. Try again in a minute.')
  }
}

// When the next call may go out, for the screens: null while nothing is waiting.
export const $jupiterWait = atom<number | null>(null)
let openAt = 0
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

async function turn() {
  // A phone clock set back must not turn a short wait into a long one.
  const wait = Math.min(openAt - Date.now(), PATIENCE_MS)
  if (wait <= 0) return
  $jupiterWait.set(Date.now() + wait)
  await sleep(wait)
  $jupiterWait.set(null)
}

// Jupiter says on every answer how many calls are left and when the next one opens, both by its own clock. Following that fits whatever limit applies, a shared connection included.
function pace(res: Response, attempt: number) {
  const left = res.headers.get('x-ratelimit-remaining')
  if (res.status !== 429 && !(left !== null && Number(left) <= 0)) return
  const wait = Number(res.headers.get('x-ratelimit-reset') ?? NaN) * 1000 - Date.parse(res.headers.get('date') ?? '')
  const known = Number.isFinite(wait) ? Math.max(wait, 250) : res.status === 429 ? 1000 * 2 ** attempt : 0
  // Phones that share an address are all told the same second. A refused one comes back at a moment of its own, later with every try.
  const own = res.status === 429 ? Math.random() * SPREAD_MS * (attempt + 1) : 0
  openAt = Date.now() + Math.min(known, MAX_WAIT_MS) + own
}

async function ask(url: string): Promise<{ status: number; body: unknown }> {
  const from = Date.now()
  for (let i = 0; i === 0 || Date.now() - from < PATIENCE_MS; i++) {
    await turn()
    // A redirect would hand the wallet address and the amounts to a host that is not on the app's list.
    const res = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(NET_MS) }).catch((e: unknown) => {
      throw new JupiterDown(
        e instanceof Error && e.name === 'TimeoutError' ? 'Jupiter did not answer in time. Try again.' : 'Could not reach Jupiter. Check your connection and try again.',
      )
    })
    pace(res, i)
    if (res.status === 429) continue
    if (res.status >= 500) throw new JupiterDown('Jupiter is not answering right now. Try again in a minute.')
    return { body: await res.json().catch(() => null), status: res.status }
  }
  throw new JupiterBusy()
}

// An answer this version can work with: a version 0 swap, or Jupiter saying that there is no route.
const usable = ({ status, body }: { status: number; body: unknown }) => {
  const b = body as { swapInstruction?: unknown; transactionVersion?: unknown } | null
  return status === 200 ? !!b?.swapInstruction && b.transactionVersion === 0 : judgeQuote(status, body) === 'no-route'
}

// Our service may have moved the app to another API version. If that one gives no usable answer, the address built into the app is asked, so a wrong word from the service never stops a sale.
let dead: string | null = null
async function get(path: string): Promise<{ status: number; body: unknown }> {
  const { jupiter } = await loadConfig()
  if (jupiter !== BUILT_IN.jupiter && jupiter !== dead) {
    const moved = await ask(jupiter + path).catch((e: unknown) => {
      if (e instanceof JupiterBusy) throw e
      return null
    })
    if (moved && usable(moved)) return moved
    dead = jupiter
  }
  return ask(BUILT_IN.jupiter + path)
}

interface WireInstruction {
  programId: string
  accounts: { pubkey: string; isSigner: boolean; isWritable: boolean }[]
  data: string
}

export interface JupBuild {
  inputMint: string
  outputMint: string
  inAmount: string
  outAmount: string
  otherAmountThreshold: string
  priceImpactPct: string
  slippageBps: number
  routePlan: { swapInfo: { label: string; inputMint?: string; outputMint?: string } }[]
  transactionVersion: number
  computeBudgetInstructions: WireInstruction[]
  setupInstructions: WireInstruction[]
  swapInstruction: WireInstruction
  cleanupInstruction: WireInstruction | null
  otherInstructions: WireInstruction[]
  tipInstruction: WireInstruction | null
  addressesByLookupTableAddress: Record<string, string[]> | null
  blockhashWithMetadata: { blockhash: number[]; lastValidBlockHeight: number }
}

// Priced with no wallet connected: Jupiter needs some address to build for. Nothing built for it is ever signed.
export const NO_WALLET_YET = '11111111111111111111111111111111'
// Room for the compute limit the app adds to what Jupiter measured.
const MAX_BUILD_BYTES = 1_200

// dynamicSwap is off: a route whose split is chosen on chain is not the route that was checked. The version is always named, because Jupiter's default changes on 1 February 2027.
export const askJupiter = (want: { inputMint: string; outputMint: string; amount: bigint; taker?: string }) =>
  get(
    `/build?inputMint=${want.inputMint}&outputMint=${want.outputMint}&amount=${want.amount}&taker=${want.taker ?? NO_WALLET_YET}` +
      `&slippageBps=${SWAP_SLIPPAGE_BPS}&transactionVersion=0&dynamicSwap=false&computeUnitPricePercentile=high&maxBytes=${MAX_BUILD_BYTES}`,
  )

const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111'
const MAX_WIRE_BYTES = 1232
const wrong = (why: string): never => {
  throw new SwapVerifyError('The swap Jupiter built was refused: ' + why)
}

const fromWire = (ix: WireInstruction): Instruction => ({
  accounts: ix.accounts.map((a) => ({
    address: address(a.pubkey),
    role: a.isSigner
      ? a.isWritable
        ? AccountRole.WRITABLE_SIGNER
        : AccountRole.READONLY_SIGNER
      : a.isWritable
        ? AccountRole.WRITABLE
        : AccountRole.READONLY,
  })),
  data: getBase64Encoder().encode(ix.data) as Uint8Array,
  programAddress: address(ix.programId),
})

const le = (n: bigint, bytes: number) => Array.from({ length: bytes }, (_, i) => Number((n >> BigInt(8 * i)) & 255n))

// Jupiter leaves the compute limit to the app. Live stock routes used 76,000 to 170,000 units at one to three steps (2 January 2027); this leaves at least twice that.
// A route that needs more fails its simulation, so it is refused before signing.
const unitsFor = (steps: number) => Math.min(1_400_000, 200_000 + 150_000 * steps)

// Jupiter's price per compute unit, lowered so that price times limit never passes the priority fee cap.
function budget(ixs: WireInstruction[], limit: number): Instruction[] {
  if (ixs.length > 1) wrong('it has a compute budget instruction it should not have')
  const d = ixs.length ? (getBase64Encoder().encode(ixs[0].data) as Uint8Array) : null
  if (d && (ixs[0].programId !== COMPUTE_BUDGET || d[0] !== 3 || d.length !== 9)) wrong('it has a compute budget instruction it should not have')
  const asked = d ? d.slice(1).reduceRight((n, b) => (n << 8n) | BigInt(b), 0n) : 0n
  const most = (BigInt(MAX_PRIORITY_LAMPORTS) * 1_000_000n) / BigInt(limit)
  const price = asked < most ? asked : most
  const programAddress = address(COMPUTE_BUDGET)
  return [
    { data: Uint8Array.from([2, ...le(BigInt(limit), 4)]), programAddress },
    { data: Uint8Array.from([3, ...le(price, 8)]), programAddress },
  ]
}

// Puts Jupiter's instructions into one version 0 transaction, paid by the owner. Everything Jupiter returned goes in, asked for or not: verifyBuySwap reads the finished bytes and refuses what does not belong.
// The lookup tables only shorten the message. What Jupiter says they hold is not believed: the verifier reads them from the chain.
export function assemble(b: JupBuild, owner: string): { txBase64: string; lastValidBlockHeight: number } {
  if (b.transactionVersion !== 0) wrong('it is not a version 0 transaction')
  const height = b.blockhashWithMetadata?.lastValidBlockHeight
  try {
    const instructions = [
      ...budget(b.computeBudgetInstructions, unitsFor(b.routePlan.length)),
      ...[...b.setupInstructions, b.swapInstruction, ...(b.cleanupInstruction ? [b.cleanupInstruction] : []), ...(b.otherInstructions ?? []), ...(b.tipInstruction ? [b.tipInstruction] : [])].map(fromWire),
    ]
    const tables = Object.fromEntries(Object.entries(b.addressesByLookupTableAddress ?? {}).map(([k, v]) => [address(k), v.map((a) => address(a))]))
    const blockhash = getBase58Decoder().decode(Uint8Array.from(b.blockhashWithMetadata.blockhash)) as Blockhash
    const tx = compileTransaction(
      pipe(
        createTransactionMessage({ version: 0 }),
        (m) => setTransactionMessageFeePayer(address(owner), m),
        (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash, lastValidBlockHeight: BigInt(height) }, m),
        (m) => appendTransactionMessageInstructions(instructions, m),
        (m) => compressTransactionMessageUsingAddressLookupTables(m, tables),
      ),
    )
    if (getTransactionEncoder().encode(tx).length > MAX_WIRE_BYTES) wrong('it does not fit in one transaction')
    return { lastValidBlockHeight: height, txBase64: getBase64EncodedWireTransaction(tx) }
  } catch (e) {
    if (e instanceof SwapVerifyError) throw e
    return wrong('its instructions could not be read')
  }
}
