// Mainnet proof run of Stockpile's buy path without the phone UI:
// Stockpile API picks the issuer -> Jupiter Swap API V2 /build -> assemble -> simulate -> sign with a local keypair -> send -> poll to a terminal state -> read the token balance.
// usage: node scripts/proof-buy.mjs <keypair.json> <rwa-id> <usd>
//        node scripts/proof-buy.mjs --dry <wallet address> <rwa-id> <usd>   builds and simulates for that wallet, and stops: no key, nothing signed
import { readFileSync } from 'node:fs'
import {
  appendTransactionMessageInstructions,
  compileTransaction,
  compressTransactionMessageUsingAddressLookupTables,
  createKeyPairFromBytes,
  createTransactionMessage,
  getAddressFromPublicKey,
  getBase58Decoder,
  getBase64Encoder,
  getBase64EncodedWireTransaction,
  getSignatureFromTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransaction,
} from '@solana/kit'

const args = process.argv.slice(2)
const dry = args[0] === '--dry'
const [who, assetId = 'coca-cola', usd = '0.1'] = dry ? args.slice(1) : args
const RPC = 'https://api.mainnet-beta.solana.com'
const USDC = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
const rpc = async (method, params) =>
  await (
    await fetch(RPC, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
  ).json()

const kp = dry ? null : await createKeyPairFromBytes(new Uint8Array(JSON.parse(readFileSync(who, 'utf8'))))
const owner = kp ? await getAddressFromPublicKey(kp.publicKey) : who
const asset = await (await fetch(`https://shelf-api-rose.vercel.app/api/asset?id=${assetId}&app=0.5.0`)).json()
// best is null where buying is not offered. A dry run buys nothing, so it takes the deepest xStocks token then.
const issuer = asset.issuers.find((i) => i.mint === asset.best) ?? (dry ? asset.issuers.find((i) => i.issuer === 'xStocks') : undefined)
if (!issuer) throw new Error('Stockpile found no routable issuer')
console.log(`owner ${owner}\nbuying $${usd} of ${issuer.symbol} (${issuer.issuer}) mint ${issuer.mint}`)

const amount = Math.round(Number(usd) * 1e6)
const build = await (
  await fetch(
    `https://api.jup.ag/swap/v2/build?inputMint=${USDC}&outputMint=${issuer.mint}&amount=${amount}&taker=${owner}&slippageBps=100&transactionVersion=0&dynamicSwap=false&computeUnitPricePercentile=medium&maxBytes=1200`,
  )
).json()
if (!build.outAmount) throw new Error('no swap: ' + JSON.stringify(build))
const mult = Number.isFinite(issuer.multiplier) && issuer.multiplier > 0 ? issuer.multiplier : null
const shares = (rawUi) => (mult === null ? 'unknown (multiplier unread)' : rawUi * mult)
console.log(
  `quote out ${shares(build.outAmount / 10 ** issuer.decimals)} ${issuer.symbol} shares, impact ${(build.priceImpactPct * 100).toFixed(3)}%`,
)

const COMPUTE = 'ComputeBudget111111111111111111111111111111'
const UNITS = 800_000
const MAX_PRIORITY_LAMPORTS = 20_000
const price = build.computeBudgetInstructions[0] ? Buffer.from(build.computeBudgetInstructions[0].data, 'base64').readBigUInt64LE(1) : 0n
const most = BigInt(Math.floor((MAX_PRIORITY_LAMPORTS * 1e6) / UNITS))
const budget = (tag, size, value) => {
  const data = Buffer.alloc(1 + size)
  data[0] = tag
  for (let i = 0; i < size; i++) data[1 + i] = Number((BigInt(value) >> BigInt(8 * i)) & 255n)
  return { data, programAddress: COMPUTE }
}
const ix = (x) => ({
  accounts: x.accounts.map((a) => ({ address: a.pubkey, role: (a.isSigner ? 2 : 0) + (a.isWritable ? 1 : 0) })),
  data: getBase64Encoder().encode(x.data),
  programAddress: x.programId,
})
const { blockhash, lastValidBlockHeight } = build.blockhashWithMetadata
const tx = compileTransaction(
  pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(owner, m),
    (m) => setTransactionMessageLifetimeUsingBlockhash({ blockhash: getBase58Decoder().decode(Uint8Array.from(blockhash)), lastValidBlockHeight: BigInt(lastValidBlockHeight) }, m),
    (m) =>
      appendTransactionMessageInstructions(
        [budget(2, 4, UNITS), budget(3, 8, price < most ? price : most), ...[...build.setupInstructions, build.swapInstruction, build.cleanupInstruction, ...build.otherInstructions].filter(Boolean).map(ix)],
        m,
      ),
    (m) => compressTransactionMessageUsingAddressLookupTables(m, build.addressesByLookupTableAddress ?? {}),
  ),
)
const sim = (await rpc('simulateTransaction', [getBase64EncodedWireTransaction(tx), { encoding: 'base64', sigVerify: false, replaceRecentBlockhash: true, commitment: 'confirmed' }])).result?.value
if (!sim || sim.err) throw new Error('simulation failed: ' + JSON.stringify(sim?.err ?? 'no answer'))
console.log(`simulated on mainnet: ok, ${sim.unitsConsumed} compute units`)
if (dry) process.exit(0)
const signed = await signTransaction([kp], tx)
const sig = getSignatureFromTransaction(signed)
const sent = await rpc('sendTransaction', [
  getBase64EncodedWireTransaction(signed),
  { encoding: 'base64', maxRetries: 5 },
])
if (sent.error) throw new Error('send failed: ' + JSON.stringify(sent.error))
console.log('sent', sig)

for (let i = 0; i < 60; i++) {
  const st = (await rpc('getSignatureStatuses', [[sig], { searchTransactionHistory: true }])).result?.value?.[0]
  if (st?.err) throw new Error('failed onchain: ' + JSON.stringify(st.err))
  if (st?.confirmationStatus === 'confirmed' || st?.confirmationStatus === 'finalized') {
    const bal = await rpc('getTokenAccountsByOwner', [owner, { mint: issuer.mint }, { encoding: 'jsonParsed' }])
    const ta = bal.result?.value?.[0]?.account.data.parsed.info.tokenAmount
    const rawHeld = ta ? Number(ta.amount) / 10 ** ta.decimals : 0
    console.log(
      `${st.confirmationStatus}: https://solscan.io/tx/${sig}\nwallet now holds ${shares(rawHeld)} ${issuer.symbol} shares`,
    )
    process.exit(rawHeld > 0 ? 0 : 1)
  }
  await new Promise((r) => setTimeout(r, 2000))
}
throw new Error('not confirmed after 120s: ' + sig)
