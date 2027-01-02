import {
  address,
  decompileTransactionMessageFetchingLookupTables,
  getAddressDecoder,
  getAddressEncoder,
  getBase64Decoder,
  getBase64Encoder,
  getCompiledTransactionMessageDecoder,
  getCompiledTransactionMessageEncoder,
  getProgramDerivedAddress,
  getTransactionDecoder,
  getTransactionEncoder,
} from '@solana/kit'
import { isSolanaError, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED } from '@solana/kit'
import type { Address, Base64EncodedWireTransaction, Rpc as KitRpc, SolanaRpcApi } from '@solana/kit'

export const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
export const WSOL = 'So11111111111111111111111111111111111111112'
export const SWAP_SLIPPAGE_BPS = 100
// Jupiter is asked for at most 20_000 lamports of priority fee. Anything over this is not what was asked for.
export const MAX_PRIORITY_LAMPORTS = 20_000
export const MAX_REFERENCE_GAP_PCT = 5
// A transaction pays this much per signature. The swap has exactly one signer.
export const BASE_FEE_LAMPORTS = 5000n
// No swap is worth more than this in network fees: 0.002 SOL.
export const MAX_FEE_LAMPORTS = 2_000_000n
// One new token account costs about 0.002 SOL. A node that says more than 0.01 SOL for one is not believed.
export const MAX_RENT_LAMPORTS = 10_000_000n
const ACCOUNT_READS = 3

const COMPUTE_BUDGET = 'ComputeBudget111111111111111111111111111111'
const ATA_PROGRAM = 'ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL'
const JUPITER = 'JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4'
const SYSTEM = '11111111111111111111111111111111'
const TOKEN = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const TOKEN_2022 = 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
// route_v2, the only Jupiter instruction the app signs: accounts and arguments read from the same IDL as the Swap enum below.
const ROUTE = [0xbb, 0x64, 0xfa, 0xcc, 0x31, 0xc4, 0xaf, 0x14]
const EVENT_AUTHORITY = 'D8cy77BBepLMngZx6ZukaTff5hCt1HrWyKk3Hnd9oitf'
const MAX_KEYS = 100
const MAX_STEPS = 20

// Byte layout of every variant of Jupiter's Swap enum, in enum order: tags 0 to 229, read from the Anchor IDL account of the Jupiter v6 program
// (JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4) at slot 485095410 on 2026-12-23, unchanged at slot 488924309 on 2027-01-02. A number is that many fixed bytes. The jupiter-amm-interface crate orders
// the enum differently from the program, so it is not used. Any tag not listed is refused.
// o = Option<RemainingAccountsInfo>, r = RemainingAccountsInfo, n = Option<u8>, s = bytes, c = Vec<CandidateSwap>, k = Vec<CandidateSwapWithBps>.
type Layout = (number | 'o' | 'r' | 'n' | 's' | 'c' | 'k')[]
const SWAP_FIELDS: Layout[] = [
  [], // 0 Saber
  [], // 1 SaberAddDecimalsDeposit
  [], // 2 SaberAddDecimalsWithdraw
  [], // 3 TokenSwap
  [], // 4 Sencha
  [], // 5 Step
  [], // 6 Cropper
  [], // 7 Raydium
  [1], // 8 Crema
  [], // 9 Lifinity
  [], // 10 Mercurial
  [], // 11 Cykura
  [1], // 12 Serum
  [], // 13 MarinadeDeposit
  [], // 14 MarinadeUnstake
  [1], // 15 Aldrin
  [1], // 16 AldrinV2
  [1], // 17 Whirlpool
  [1], // 18 Invariant
  [], // 19 Meteora
  [], // 20 GooseFX
  [1], // 21 DeltaFi
  [], // 22 Balansol
  [1], // 23 MarcoPolo
  [1], // 24 Dradex
  [], // 25 LifinityV2
  [], // 26 RaydiumClmm
  [1], // 27 Openbook
  [1], // 28 Phoenix
  [16], // 29 Symmetry
  [], // 30 TokenSwapV2
  [], // 31 HeliumTreasuryManagementRedeemV0
  [], // 32 StakeDexStakeWrappedSol
  [4], // 33 StakeDexSwapViaStake
  [], // 34 GooseFXV2
  [], // 35 Perps
  [], // 36 PerpsAddLiquidity
  [], // 37 PerpsRemoveLiquidity
  [], // 38 MeteoraDlmm
  [1], // 39 OpenBookV2
  [], // 40 RaydiumClmmV2
  [4], // 41 StakeDexPrefundWithdrawStakeAndDepositStake
  [3], // 42 Clone
  [10], // 43 SanctumS
  [5], // 44 SanctumSAddLiquidity
  [5], // 45 SanctumSRemoveLiquidity
  [], // 46 RaydiumCP
  [1, 'o'], // 47 WhirlpoolSwapV2
  [], // 48 OneIntro
  [], // 49 PumpWrappedBuy
  [], // 50 PumpWrappedSell
  [], // 51 PerpsV2
  [], // 52 PerpsV2AddLiquidity
  [], // 53 PerpsV2RemoveLiquidity
  [], // 54 MoonshotWrappedBuy
  [], // 55 MoonshotWrappedSell
  [], // 56 StabbleStableSwap
  [], // 57 StabbleWeightedSwap
  [1], // 58 Obric
  [], // 59 FoxBuyFromEstimatedCost
  [1], // 60 FoxClaimPartial
  [1], // 61 SolFi
  [], // 62 SolayerDelegateNoInit
  [], // 63 SolayerUndelegateNoInit
  [1], // 64 TokenMill
  [], // 65 DaosFunBuy
  [], // 66 DaosFunSell
  [], // 67 ZeroFi
  [], // 68 StakeDexWithdrawWrappedSol
  [], // 69 VirtualsBuy
  [], // 70 VirtualsSell
  [2], // 71 Perena
  [], // 72 PumpSwapBuy
  [], // 73 PumpSwapSell
  [], // 74 Gamma
  ['r'], // 75 MeteoraDlmmSwapV2
  [], // 76 Woofi
  [], // 77 MeteoraDammV2
  [], // 78 MeteoraDynamicBondingCurveSwap
  [], // 79 StabbleStableSwapV2
  [], // 80 StabbleWeightedSwapV2
  [8], // 81 RaydiumLaunchlabBuy
  [8], // 82 RaydiumLaunchlabSell
  [], // 83 BoopdotfunWrappedBuy
  [], // 84 BoopdotfunWrappedSell
  [1], // 85 Plasma
  [2], // 86 GoonFi
  [9], // 87 HumidiFi
  [], // 88 MeteoraDynamicBondingCurveSwapWithRemainingAccounts
  [1], // 89 TesseraV
  [], // 90 PumpWrappedBuyV2
  [], // 91 PumpWrappedSellV2
  [], // 92 PumpSwapBuyV2
  [], // 93 PumpSwapSellV2
  [1], // 94 Heaven
  [1], // 95 SolFiV2
  [], // 96 Aquifer
  [], // 97 PumpWrappedBuyV3
  [], // 98 PumpWrappedSellV3
  [], // 99 PumpSwapBuyV3
  [], // 100 PumpSwapSellV3
  [], // 101 JupiterLendDeposit
  [], // 102 JupiterLendRedeem
  [1, 'o'], // 103 DefiTuna
  [1], // 104 AlphaQ
  [], // 105 RaydiumV2
  [1], // 106 SarosDlmm
  [1], // 107 Futarchy
  [], // 108 MeteoraDammV2WithRemainingAccounts
  [], // 109 Obsidian
  [1], // 110 WhaleStreet
  ['c', 'n'], // 111 DynamicV1
  [], // 112 PumpWrappedBuyV4
  [], // 113 PumpWrappedSellV4
  [], // 114 CarrotIssue
  [], // 115 CarrotRedeem
  [1], // 116 Manifest
  [1], // 117 BisonFi
  [9], // 118 HumidiFiV2
  [1], // 119 PerenaStar
  [1, 's'], // 120 JupiterRfqV2
  [1], // 121 GoonFiV2
  [16], // 122 Scorch
  [48], // 123 VaultLiquidUnstake
  [], // 124 XOrca
  [1], // 125 Quantum
  [17], // 126 WhaleStreetV2
  [1], // 127 Riptide
  [], // 128 RunnerRodeo
  [1], // 129 TaurusFi
  [], // 130 Omnipair
  [], // 131 MSwap
  [1], // 132 Hylo
  [], // 133 VoltrDeposit
  [], // 134 VoltrWithdraw
  [10], // 135 SanctumSV2
  [1], // 136 LemmingsFi
  [], // 137 ScaleVmmBuy
  [], // 138 ScaleVmmSell
  [], // 139 ScaleAmmBuy
  [], // 140 ScaleAmmSell
  [1], // 141 BisonFiV2
  [], // 142 Trends
  [], // 143 HumaDeposit
  [], // 144 HumaInstantWithdraw
  [1], // 145 Kipseli
  ['k', 2], // 146 DynamicV2
  [], // 147 PumpSwapBuyV3WithCashbackClaim
  [], // 148 PumpSwapSellV3WithCashbackClaim
  [], // 149 PumpWrappedBuyV4WithCashbackClaim
  [], // 150 PumpWrappedSellV4WithCashbackClaim
  [1], // 151 GoonFiV3
  [1], // 152 PumpWrappedBuyV5
  [1], // 153 PumpWrappedSellV5
  [], // 154 ZeroFiSwapV2
  [2], // 155 BisonFiPredict
  [], // 156 ByrealDynamicV3
  [9], // 157 Flux
  [], // 158 VaultLiquidSellLst
  [8], // 159 VaultLiquidBuyLst
  [1], // 160 KipseliV2
  [5], // 161 Deriverse
  [1], // 162 Hadron
  [], // 163 BinaryFi
  [1], // 164 Metric
  [1], // 165 JupiterLendDexSwap
  [1], // 166 Gatorswap
  [2], // 167 Flint
  [1], // 168 Denali
  [], // 169 PerenaStarV2Deposit
  [1], // 170 PerenaStarV2WithdrawFromExternal
  [1], // 171 SanctumSols
  [1], // 172 HyloV2
  [], // 173 SanctumPamm
  [1], // 174 Archer
  [], // 175 TrenchWrappedBuy
  [], // 176 TrenchWrappedSell
  [1], // 177 BisonFiMarketBacked
  [1], // 178 TesseraVV2
  [], // 179 Stableswap
  [], // 180 BinaryFiV2
  [1], // 181 KipseliV3
  [1], // 182 PerenaStarV2TrancheDeposit
  [1, 'n'], // 183 PerenaStarV2TrancheWithdrawFromExternal
  [1], // 184 Quay
  [57], // 185 HumidiFiRouter
  [65], // 186 HumidiFiRouterV2
  [2], // 187 PumpWrappedBuyV6
  [], // 188 HyloRouter
  [1], // 189 Memefun
  [81], // 190 HumidiFiRouterV3
  [2], // 191 PumpWrappedBuyV7
  [1], // 192 PumpWrappedSellV6
  [1], // 193 PumpSwapBuyV4
  [1], // 194 PumpSwapSellV4
  [], // 195 ZeroFiSwapV3
  [1], // 196 DenaliV2
  [1], // 197 QuantumV2
  [], // 198 DrFraudsworthSolBuy
  [1], // 199 DrFraudsworthSolSell
  [], // 200 DrFraudsworthSplBuy
  [], // 201 DrFraudsworthSplSell
  [], // 202 DrFraudsworthVaultConvert
  [1], // 203 BisonFiMarketBackedV2
  [1], // 204 GoonFiV4
  [1], // 205 BisonFiMarketBackedV3
  [1], // 206 KipseliV4
  [16], // 207 ScorchV2
  [1], // 208 TesseraVV3
  [1], // 209 QuantumV3
  ['r'], // 210 MeteoraDlmmPro
  [], // 211 HyloRouterV2
  [], // 212 BinaryFiV3
  [1], // 213 HadronV2
  [], // 214 ObsidianV2
  [1], // 215 RiptideV2
  [], // 216 BinaryFiV4
  [], // 217 LendReferralDepositUnderlying
  [], // 218 LendReferralRedeemToUnderlying
  [], // 219 LendReferralDepositFToken
  [], // 220 LendReferralRedeemToFToken
  [], // 221 RiseBuy
  [], // 222 RiseSell
  [], // 223 RiseLaunchBuy
  [], // 224 RiseLaunchSell
  [1], // 225 SendfunLaunchpad
  [1], // 226 SendfunDex
  [60], // 227 HumidiFiRouterToken
  [], // 228 ZeroFiSwapV4
  [1], // 229 Magpi
]
// Layout of each variant of CandidateSwap, from the same IDL.
const CANDIDATES: Layout[] = [
  [9], // 0 HumidiFi
  [1], // 1 TesseraV
  [9], // 2 HumidiFiV2
  [], // 3 RaydiumV2
  [], // 4 RaydiumClmm
  [1], // 5 Whirlpool
  [], // 6 ZeroFi
  [1], // 7 BisonFiV2
  [1], // 8 GoonFiV2
  [1], // 9 GoonFiV3
  [1, 'o'], // 10 WhirlpoolV2
  [], // 11 ZeroFiSwapV2
  [1], // 12 BisonFiMarketBacked
  [], // 13 RaydiumClmmV2
  [1], // 14 TesseraVV2
  [57], // 15 HumidiFiRouter
  [65], // 16 HumidiFiRouterV2
  [81], // 17 HumidiFiRouterV3
  [], // 18 ZeroFiSwapV3
  [1], // 19 BisonFiMarketBackedV2
  [1], // 20 GoonFiV4
  [1], // 21 BisonFiMarketBackedV3
  [1], // 22 TesseraVV3
  [16], // 23 ScorchV2
  [60], // 24 HumidiFiRouterToken
  [], // 25 ZeroFiSwapV4
  [1], // 26 Manifest
]
const MAX_BYTES = 1232

export class SwapVerifyError extends Error {}

/** The wallet holds less than the swap needs. Said before the simulation, with both numbers. */
export class NotEnough extends SwapVerifyError {}

/** The node that answered is behind the one that was read first. Not a verdict on the swap. */
export class NetworkBehind extends Error {
  constructor() {
    super('The network is behind right now, so nothing was checked or signed. Try again in a moment.')
  }
}

/** The network says this exact transaction fails right now. */
export class SimulationFailed extends SwapVerifyError {
  detail: string
  constructor(detail: string) {
    super('This swap would fail on chain right now, so it was stopped before signing.')
    this.detail = detail
  }
}

type Rpc = Parameters<typeof decompileTransactionMessageFetchingLookupTables>[1]

export interface SwapExpectation {
  txBase64: string
  owner: string
  inMint?: string
  outMint: string
  micros: number | bigint
  outAmount: string
  /** Token mints the quote's route passes through; Jupiter opens an account of yours for each one. */
  routeMints?: string[]
  rpc: Rpc
}

const MAX_ROUTE_MINTS = 3

export const routeMintsOf = (quote: {
  routePlan?: { swapInfo?: { inputMint?: string; outputMint?: string } }[]
}): string[] =>
  [...new Set((quote.routePlan ?? []).flatMap((r) => [r.swapInfo?.inputMint, r.swapInfo?.outputMint]))].filter(
    (m): m is string => typeof m === 'string',
  )

export interface VerifiedSwap {
  ataCreates: string[]
  priorityLamports: number
  writable: string[]
  inAmount: bigint
  minOut: bigint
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

// The quote must be for what the person asked: the same two mints and exactly the amount. Everything after this takes the request, not the quote, as the truth.
export function assertQuoteMatches(
  q: { inputMint?: unknown; outputMint?: unknown; inAmount?: unknown },
  want: { inputMint: string; outputMint: string; amount: bigint },
) {
  const same =
    q.inputMint === want.inputMint &&
    q.outputMint === want.outputMint &&
    typeof q.inAmount === 'string' &&
    /^[0-9]+$/.test(q.inAmount) &&
    BigInt(q.inAmount) === want.amount
  if (!same) throw new SwapVerifyError('The quote is not for what you asked for, so nothing was sent.')
}

const LOOKUP_TABLE_PROGRAM = 'AddressLookupTab1e1111111111111111111111111'
const U64_MAX = '18446744073709551615'

// Every lookup table a transaction reads must belong to the lookup table program and not be on its way out.
async function assertTables(tables: Address[], rpc: SwapExpectation['rpc']) {
  if (!tables.length) return
  const res = await rpc
    .getMultipleAccounts(tables, { encoding: 'jsonParsed', commitment: 'confirmed' })
    .send({ abortSignal: AbortSignal.timeout(10_000) })
    .catch(() => bad('a lookup table it uses could not be read'))
  type Table = { owner: string; data: { parsed?: { info?: { deactivationSlot?: unknown } } } } | null
  const found = res.value as unknown as Table[]
  if (found.length !== tables.length) bad('a lookup table it uses could not be read')
  for (const t of found)
    if (!t || t.owner !== LOOKUP_TABLE_PROGRAM || String(t.data?.parsed?.info?.deactivationSlot) !== U64_MAX)
      bad('a lookup table it uses is not an active address lookup table')
}

// Message version 0 starts with 0x80. Legacy messages and every newer version are refused before anything else is read.
function assertVersion0(wire: ArrayLike<number>) {
  const signatures = wire[0]
  if (!(signatures >= 1 && signatures < 128) || wire[1 + 64 * signatures] !== 0x80) bad('it is not a version 0 transaction')
}

// Reads the route arguments from the front, exactly as the program does, and refuses anything it cannot account for byte by byte.
export function parseRoute(d: ArrayLike<number>) {
  let at = 8
  const need = (n: number) => {
    if (at + n > d.length) bad('its route data is cut short')
  }
  const count = () => {
    need(4)
    const n = Number(u(d, at, 4))
    at += 4
    if (n > MAX_BYTES) bad('its route data does not parse')
    return n
  }
  const flag = () => {
    need(1)
    const f = d[at++]
    if (f > 1) bad('its route data does not parse')
    return f === 1
  }
  const candidate = () => {
    need(1)
    const layout = CANDIDATES[d[at++]]
    if (layout === undefined) bad('its route data does not parse')
    walk(layout)
  }
  const skip = (n: number) => {
    at += n
    need(0)
  }
  const walk = (items: Layout) => {
    for (const it of items) {
      if (typeof it === 'number') skip(it)
      else if (it === 'n') {
        if (flag()) skip(1)
      } else if (it === 'o') {
        if (flag()) skip(2 * count())
      } else if (it === 'r') skip(2 * count())
      else if (it === 's') skip(count())
      else if (it === 'c') for (let i = count(); i > 0; i--) candidate()
      else
        for (let i = count(); i > 0; i--) {
          candidate()
          skip(4)
        }
    }
  }
  need(22)
  const inAmount = u(d, at, 8)
  const outAmount = u(d, at + 8, 8)
  const slippageBps = Number(u(d, at + 16, 2))
  const feeBps = Number(u(d, at + 18, 2))
  const positiveSlippageBps = Number(u(d, at + 20, 2))
  at += 22
  const steps = count()
  if (steps < 1 || steps > MAX_STEPS) bad('its route has ' + steps + ' steps')
  for (let s = 0; s < steps; s++) {
    need(1)
    const tag = d[at++]
    const fields = SWAP_FIELDS[tag]
    if (fields === undefined) bad('its route uses a swap type that is not known (' + tag + ')')
    walk(fields)
    // The share of the step in basis points, then the input and output index.
    skip(4)
  }
  // Jupiter may end a route with a slippage limit per step: a count, then ten bytes each. It can only make the swap stricter, and anything else after the route is refused.
  if (at !== d.length && !(d.length === at + 4 + 10 * steps && Number(u(d, at, 4)) === steps)) bad('its route data has bytes nobody asked for')
  return { inAmount, outAmount, slippageBps, feeBps, positiveSlippageBps }
}

// The wallet signs only what this accepts: one spend of exactly the leg's input, into the owner's own token account, nothing else.
export async function verifyBuySwap(x: SwapExpectation): Promise<VerifiedSwap> {
  const inMint = x.inMint ?? USDC
  const inAmount = BigInt(x.micros)
  assertVersion0(getBase64Encoder().encode(x.txBase64))
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(x.txBase64))
  if (tx.messageBytes[0] !== 0x80) bad('it is not a version 0 transaction')
  const signers = Object.keys(tx.signatures)
  if (signers.length !== 1 || signers[0] !== x.owner) bad('it needs a signature from someone other than you')
  const compiled = getCompiledTransactionMessageDecoder().decode(tx.messageBytes)
  await assertTables(
    ('addressTableLookups' in compiled ? (compiled.addressTableLookups ?? []) : []).map((t) => t.lookupTableAddress),
    x.rpc,
  )
  const msg = await decompileTransactionMessageFetchingLookupTables(compiled, x.rpc, {
    abortSignal: AbortSignal.timeout(10_000),
    commitment: 'confirmed',
  }).catch(() => bad('a lookup table it uses could not be read'))
  if (msg.feePayer.address !== x.owner) bad('the fee payer is not your wallet')

  const ataCreates: string[] = []
  let limit: bigint | null = null
  let price: bigint | null = null
  let route = 0
  let wrapped = 0
  let synced = 0
  const hops = (x.routeMints ?? []).filter((m) => ![x.outMint, inMint, USDC, WSOL].includes(m))
  if (hops.length > MAX_ROUTE_MINTS) bad('the route passes through too many tokens')
  const wanted = new Set([x.outMint, inMint, USDC, WSOL, ...hops])
  const wsolAta = await ataAddress(x.owner, TOKEN, WSOL)
  const inbound = [await ataAddress(x.owner, TOKEN, inMint)]
  const outbound = [await ataAddress(x.owner, TOKEN, x.outMint), await ataAddress(x.owner, TOKEN_2022, x.outMint)]
  if (inMint !== USDC && inMint !== WSOL) inbound.push(await ataAddress(x.owner, TOKEN_2022, inMint))
  const writable = new Set<string>([x.owner])
  let minOut = 0n

  for (const ix of msg.instructions) {
    const data = ix.data ?? new Uint8Array()
    const accounts = ix.accounts ?? []
    for (const a of accounts) if ((a.role & 1) === 1) writable.add(a.address as string)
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
    } else if (ix.programAddress === SYSTEM) {
      // Paying in SOL: exactly the input amount goes into the owner's own wrapped SOL account, once.
      const [from, to] = accounts.map((a) => a.address as string)
      if (inMint !== WSOL || data.length !== 12 || u(data, 0, 4) !== 2n || accounts.length !== 2)
        bad('it calls a program it should not call')
      if (from !== x.owner || to !== wsolAta || u(data, 4, 8) !== inAmount || ++wrapped > 1)
        bad('it moves SOL somewhere other than your own wrapped SOL account, or a different amount')
    } else if (ix.programAddress === TOKEN) {
      const [account, destination, authority] = accounts.map((a) => a.address as string)
      if (data.length === 1 && data[0] === 17 && accounts.length === 1 && inMint === WSOL) {
        if (account !== wsolAta || ++synced > 1) bad('it syncs an account that is not your wrapped SOL account')
        continue
      }
      // Jupiter closes the owner's wrapped SOL account back to the owner when a route passes through SOL. Closing pays every lamport to the owner, and the simulation still counts them. No other account is ever closed.
      if (data.length !== 1 || data[0] !== 9 || accounts.length < 3)
        bad('it has a token instruction it should not have')
      if (account !== wsolAta || destination !== x.owner || authority !== x.owner)
        bad('it closes an account other than your wrapped SOL or pays out to someone else')
    } else if (ix.programAddress === JUPITER) {
      route++
      if (data.length < 34 || ROUTE.some((b, i) => data[i] !== b)) bad('it is not a plain Jupiter route')
      if (accounts.length < 10) bad('the route has too few accounts')
      const at = accounts.map((a) => a.address as string)
      if (at[0] !== x.owner) bad('the route does not spend from your wallet')
      if ([at[5], at[6]].some((t) => t !== TOKEN && t !== TOKEN_2022)) bad('the route names a program that is not a token program')
      if (!inbound.includes(at[1]) || !outbound.includes(at[2]) || at[3] !== inMint || at[4] !== x.outMint)
        bad('the route does not pay from your account into your own account for this token')
      if (at[1] !== (await ataAddress(x.owner, at[5], inMint)) || at[2] !== (await ataAddress(x.owner, at[6], x.outMint)))
        bad('the route names a token program that does not hold your account')
      if (at[7] !== JUPITER && at[7] !== at[2])
        bad('the route sends the result to a different account than the one it shows')
      if (at[8] !== EVENT_AUTHORITY || at[9] !== JUPITER) bad('the route is not run by the Jupiter program')
      const r = parseRoute(data)
      const lowest = inMint === USDC || inMint === WSOL ? (inAmount * 95n) / 100n : inAmount
      if (r.inAmount > inAmount || r.inAmount < lowest)
        bad('it spends a different amount than the basket leg: between 95% and 100% of it is allowed')
      if (r.outAmount !== BigInt(x.outAmount)) bad('it returns a different amount than the quote')
      if (r.slippageBps !== SWAP_SLIPPAGE_BPS) bad('its slippage is not what was asked for')
      if (r.feeBps !== 0) bad('it takes a platform fee')
      if (r.positiveSlippageBps !== 0) bad('it keeps part of a better price for someone else')
      minOut = (r.outAmount * BigInt(10_000 - r.slippageBps)) / 10_000n
    } else {
      bad('it calls a program it should not call')
    }
  }
  if (route !== 1) bad('it has ' + route + ' swap instructions instead of one')
  if (inMint === WSOL && (wrapped !== 1 || synced !== 1)) bad('it does not wrap exactly the SOL it spends')
  if (price !== null && limit === null) bad('it sets a priority fee with no compute limit')
  const priorityLamports = price === null || limit === null ? 0 : Number((price * limit + 999_999n) / 1_000_000n)
  if (priorityLamports > MAX_PRIORITY_LAMPORTS)
    bad('its priority fee is ' + priorityLamports + ' lamports, over the ' + MAX_PRIORITY_LAMPORTS + ' limit')
  return { ataCreates, priorityLamports, writable: [...writable], inAmount, minOut }
}

export interface Snap {
  lamports: bigint
  owner: string
  data: Uint8Array
}

const SEND_TIMEOUT_MS = 10_000
const LAG_RETRIES = 3
const enc = getAddressEncoder()
const dec = getAddressDecoder()

const sameBytes = (a: Uint8Array, b: ArrayLike<number>, from: number, to: number, bFrom = from) => {
  for (let i = from; i < to; i++) if (a[i] !== b[i - from + bFrom]) return false
  return true
}
const allZero = (d: Uint8Array, from: number, to: number) => d.slice(from, to).every((b) => b === 0)

// Where the wallet's address sits in an account's data: a stake, vote, mint or multisig account names the wallet as its authority there.
function authorityAt(s: Snap | null | undefined, ownerBytes: Uint8Array): number[] {
  const at: number[] = []
  if (s)
    for (let i = 0; i + 32 <= s.data.length; i++)
      if (s.data[i] === ownerBytes[0] && sameBytes(s.data, ownerBytes, i, i + 32, 0)) at.push(i)
  return at
}

// A token account that belongs to the owner, or null for anything else (missing, not a token account, someone else's).
const ownedToken = (s: Snap | null, ownerBytes: Uint8Array) =>
  s && (s.owner === TOKEN || s.owner === TOKEN_2022) && s.data.length >= 165 && sameBytes(s.data, ownerBytes, 32, 64, 0)
    ? { mint: dec.decode(s.data.slice(0, 32)) as string, amount: u(s.data, 64, 8) }
    : null

export interface GroundTruth {
  owner: string
  inMint: string
  outMint: string
  inAmount: bigint
  minOut: bigint
  keys: string[]
  pre: (Snap | null | undefined)[]
  post: (Snap | null | undefined)[]
  fee: bigint | null
  priorityLamports: number
  ataCreates: string[]
  rentBySize: Map<number, bigint>
}

// What the simulation says would happen to the owner's balances. Any value that is missing refuses.
export function assertGroundTruth(g: GroundTruth): { received: bigint; rent: bigint; newAccounts: number; unwrapped: bigint } {
  const { keys, pre, post } = g
  if (pre.length !== keys.length || post.length !== keys.length) bad('the simulation did not return every account')
  if (g.fee === null) bad('the network fee could not be read')
  const ownerBytes = enc.encode(address(g.owner)) as Uint8Array
  const delta = new Map<string, bigint>()
  let solDrop: bigint | null = null
  let wsolDrop = 0n
  let rentKept = 0n
  let unwrapped = 0n
  let newAccounts = 0
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]
    const p = pre[i]
    const q = post[i]
    if (p === undefined || q === undefined) bad('an account could not be read: ' + key)
    if (key === g.owner) {
      if (!p || !q) bad('your wallet balance could not be read')
      solDrop = p!.lamports - q!.lamports
      continue
    }
    const pt = ownedToken(p!, ownerBytes)
    const qt = ownedToken(q!, ownerBytes)
    if (p && !pt) {
      const at = authorityAt(p, ownerBytes)
      if (at.length && (!q || q.owner !== p.owner || q.lamports < p.lamports || at.some((o) => !sameBytes(q.data, ownerBytes, o, o + 32, 0))))
        bad('it takes SOL or control from an account your wallet controls: ' + key)
    }
    if (!pt && !qt) continue
    const mint = (pt ?? qt)!.mint
    if (pt) {
      if (!qt && mint !== WSOL) bad('it closes one of your token accounts')
      if (!qt) unwrapped += pt.amount
      if (qt && mint === WSOL && qt.amount < pt.amount) bad('it spends wrapped SOL you already held')
      if (qt) {
        const [a, b] = [p!.data, q!.data]
        if (p!.owner !== q!.owner || !sameBytes(a, b, 0, 64) || !sameBytes(a, b, 72, 109) || !sameBytes(a, b, 121, 165))
          bad('it changes who controls one of your token accounts')
      }
    } else {
      if (p !== null || !g.ataCreates.includes(key))
        bad('it opens a token account of yours that it was not asked to open')
      if (!allZero(q!.data, 72, 76) || !allZero(q!.data, 129, 133) || q!.data[108] !== 1)
        bad('it gives someone else control of a new token account of yours')
      if (mint !== WSOL) {
        const rent = g.rentBySize?.get(q!.data.length)
        if (rent === undefined) bad('the rent for a new account could not be read')
        rentKept += rent!
        newAccounts++
      }
    }
    if (mint === WSOL) wsolDrop += (p?.lamports ?? 0n) - (q?.lamports ?? 0n)
    else delta.set(mint, (delta.get(mint) ?? 0n) + ((qt?.amount ?? 0n) - (pt?.amount ?? 0n)))
  }
  if (solDrop === null) bad('your wallet balance could not be read')
  const solIn = g.inMint === WSOL
  // A leg may spend 95% to 100% of the amount shown and never more; the minimum out stays what was shown.
  const buying = g.inMint === USDC || solIn
  const lowest = buying ? (g.inAmount * 95n) / 100n : g.inAmount
  if (!solIn) {
    const spentIn = -(delta.get(g.inMint) ?? 0n)
    if (spentIn > g.inAmount || spentIn < lowest) bad('it does not spend exactly the amount shown (95% to 100% of it is allowed, never more)')
  }
  const received = delta.get(g.outMint) ?? 0n
  if (received <= 0n || received < g.minOut) bad('it pays out less than the minimum shown')
  for (const [mint, d] of delta) {
    if (mint !== g.inMint && mint !== g.outMint && d < 0n)
      bad('it would take another token out of your wallet: ' + mint)
  }
  const spent = (solDrop as bigint) + wsolDrop
  const allowed = g.fee! + rentKept + (solIn ? g.inAmount : 0n)
  if (spent > allowed) bad('it would take more SOL than the fees and account rent shown')
  if (solIn && spent < lowest) bad('it does not spend the SOL amount shown')
  return { received, rent: rentKept, newAccounts, unwrapped }
}

const fromJson = (
  a: { data: readonly [string, string]; lamports: bigint | number; owner: string } | null,
): Snap | null =>
  a === null
    ? null
    : { lamports: BigInt(a.lamports), owner: a.owner, data: getBase64Encoder().encode(a.data[0]) as Uint8Array }

const safeJson = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x))

const shown = (raw: bigint, decimals: number) => String(Number(raw) / 10 ** decimals)

// Before anything is simulated: the wallet must hold the dollars (or SOL) the swap spends and the SOL for the network fee.
function assertFunds(x: { owner: string; inMint?: string }, v: VerifiedSwap, pre: (Snap | null)[], rentFloor: bigint) {
  const ownerBytes = enc.encode(address(x.owner)) as Uint8Array
  const inMint = x.inMint ?? USDC
  if (inMint !== USDC && inMint !== WSOL) return
  let sol = 0n
  let held = 0n
  pre.forEach((s, i) => {
    if (v.writable[i] === x.owner) sol = s?.lamports ?? 0n
    const t = ownedToken(s, ownerBytes)
    if (t && t.mint === inMint) held += t.amount
  })
  const fee = BASE_FEE_LAMPORTS + BigInt(v.priorityLamports) + rentFloor
  if (inMint === WSOL) {
    if (sol < v.inAmount + fee)
      throw new NotEnough(`Not enough SOL: this needs ${shown(v.inAmount + fee, 9)} SOL and your wallet holds ${shown(sol, 9)} SOL.`)
    return
  }
  if (held < v.inAmount)
    throw new NotEnough(`Not enough USDC: this needs ${shown(v.inAmount, 6)} USDC and your wallet holds ${shown(held, 6)} USDC.`)
  if (sol < fee) throw new NotEnough(`Not enough SOL for the network fee and new accounts: this needs ${shown(fee, 9)} SOL and your wallet holds ${shown(sol, 9)} SOL.`)
}

// Simulates the exact bytes about to be signed and checks the owner's balances before and after.
export async function checkGroundTruth(
  x: SwapExpectation & { rpc: KitRpc<SolanaRpcApi> },
  v: VerifiedSwap,
  minOut: bigint = v.minOut,
): Promise<{ received: bigint; rent: bigint; newAccounts: number; fee: bigint; unwrapped: bigint }> {
  const keys = v.writable
  if (keys.length > MAX_KEYS) bad('it touches ' + keys.length + ' accounts')
  const abortSignal = () => AbortSignal.timeout(SEND_TIMEOUT_MS)
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(x.txBase64))
  const addresses = keys as Address[]
  const read = () => x.rpc.getMultipleAccounts(addresses, { encoding: 'base64', commitment: 'confirmed' }).send({ abortSignal: abortSignal() })
  // The accounts are read again after the simulation. A wallet trading in between would make the balances differ from what the simulation started from, so that check is run again.
  const attempt = async () => {
    const before = await read()
    // Only the wallet's own accounts and the ones to be opened decide the checks: a pool's accounts change every slot and say nothing about what leaves the wallet.
    const ownerBytes = enc.encode(address(x.owner)) as Uint8Array
    const mine = before.value.map((a, i) => a === null || keys[i] === x.owner || !!ownedToken(fromJson(a as never), ownerBytes))
    const watched = (rows: typeof before.value) => safeJson(rows.filter((_, i) => mine[i]))
    const opened = v.ataCreates.filter((a) => before.value[keys.indexOf(a)] === null).length
    const floor = opened
      ? await x.rpc.getMinimumBalanceForRentExemption(165n).send({ abortSignal: abortSignal() }).catch(() => null)
      : 0n
    if (floor === null || BigInt(floor) < 0n) bad('the rent for a new account could not be read')
    assertFunds(x, v, before.value.map((a) => (a === null ? null : fromJson(a as never))), BigInt(floor!) * BigInt(opened))
    const simulate = () =>
      x.rpc
        .simulateTransaction(x.txBase64 as Base64EncodedWireTransaction, {
          encoding: 'base64',
          sigVerify: false,
          replaceRecentBlockhash: true,
          commitment: 'confirmed',
          minContextSlot: before.context.slot,
          accounts: { encoding: 'base64', addresses },
        })
        .send({ abortSignal: abortSignal() })
    // A node that is behind the one the accounts came from answers -32016. That says nothing about the swap: ask again, then say the network is behind.
    let sim
    for (let n = 0; !sim; n++) {
      try {
        sim = await simulate()
      } catch (e) {
        if (!isSolanaError(e, SOLANA_ERROR__JSON_RPC__SERVER_ERROR_MIN_CONTEXT_SLOT_NOT_REACHED)) throw e
        if (n >= LAG_RETRIES) throw new NetworkBehind()
      }
    }
    return { before, sim, steady: watched((await read()).value) === watched(before.value) }
  }
  let run = await attempt()
  for (let n = 1; !run.steady; n++) {
    if (n >= ACCOUNT_READS) bad('the accounts it touches kept changing while it was checked')
    run = await attempt()
  }
  const { before, sim } = run
  if (sim.value.err) throw new SimulationFailed(safeJson(sim.value.err))
  const message = getBase64Decoder().decode(tx.messageBytes)
  const fee = await x.rpc
    .getFeeForMessage(message as Parameters<typeof x.rpc.getFeeForMessage>[0], { commitment: 'confirmed' })
    .send({ abortSignal: abortSignal() })
  const after = sim.value.accounts ?? []
  // The node's fee covers the signature and the priority fee together. It must be exactly what the instructions ask for, and small.
  if (fee.value !== null) {
    const reported = BigInt(fee.value)
    if (reported > MAX_FEE_LAMPORTS) bad('the network fee is ' + reported + ' lamports, over the ' + MAX_FEE_LAMPORTS + ' limit')
    if (reported !== BASE_FEE_LAMPORTS + BigInt(v.priorityLamports))
      bad('the network fee is not the fee its instructions ask for')
  }
  const rentBySize = new Map<number, bigint>()
  for (let i = 0; i < keys.length; i++) {
    const a = i < after.length ? after[i] : null
    if (!a || !v.ataCreates.includes(keys[i])) continue
    const size = fromJson(a as never)!.data.length
    if (rentBySize.has(size)) continue
    const rent = await x.rpc
      .getMinimumBalanceForRentExemption(BigInt(size))
      .send({ abortSignal: abortSignal() })
      .catch(() => null)
    if (rent === null || !(BigInt(rent) > 0n)) bad('the rent for a new account could not be read')
    if (BigInt(rent!) > MAX_RENT_LAMPORTS) bad('one new account would cost ' + rent + ' lamports of rent, over the ' + MAX_RENT_LAMPORTS + ' limit')
    rentBySize.set(size, BigInt(rent!))
  }
  const seen = assertGroundTruth({
    owner: x.owner,
    inMint: x.inMint ?? USDC,
    outMint: x.outMint,
    inAmount: v.inAmount,
    minOut,
    keys,
    pre: before.value.map((a) => (a === null ? null : fromJson(a as never))),
    post: keys.map((_, i) => (i < after.length ? fromJson(after[i] as never) : undefined)),
    fee: fee.value === null ? null : BigInt(fee.value),
    priorityLamports: v.priorityLamports,
    ataCreates: v.ataCreates,
    rentBySize,
  })
  return { ...seen, fee: BigInt(fee.value!) }
}

// Swaps the blockhash in the message and leaves the rest alone. Run the static check again on what this returns.
export function withBlockhash(txBase64: string, blockhash: string): string {
  assertVersion0(getBase64Encoder().encode(txBase64))
  const tx = getTransactionDecoder().decode(getBase64Encoder().encode(txBase64))
  const compiled = getCompiledTransactionMessageDecoder().decode(tx.messageBytes)
  const messageBytes = getCompiledTransactionMessageEncoder().encode({ ...compiled, lifetimeToken: blockhash } as never)
  return getBase64Decoder().decode(
    getTransactionEncoder().encode({ messageBytes: messageBytes as typeof tx.messageBytes, signatures: tx.signatures }),
  )
}

// The price paid per share against the independent reference. No reference, or more than 5% away either way, refuses:
// a price far below it is a stale or pushed pool, as on the basket's server check.
export function assertNearReference(pricePerShare: number, reference: number | null | undefined) {
  if (!(reference! > 0) || !Number.isFinite(reference))
    throw new SwapVerifyError('There is no reference price to check this against, so nothing was sent.')
  if (!(pricePerShare > 0) || !Number.isFinite(pricePerShare))
    throw new SwapVerifyError('The price of this swap could not be worked out, so nothing was sent.')
  const gap = (pricePerShare / reference! - 1) * 100
  if (Math.abs(pricePerShare - reference!) * 100 > reference! * MAX_REFERENCE_GAP_PCT)
    throw new SwapVerifyError('The quote is ' + Math.abs(gap).toFixed(1) + '% ' + (gap > 0 ? 'above' : 'below') + ' the reference price ($' + pricePerShare.toFixed(2) + ' a share against $' + reference!.toFixed(2) + '), so nothing was sent.')
}