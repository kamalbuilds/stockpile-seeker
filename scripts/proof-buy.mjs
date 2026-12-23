// Mainnet proof run of Shelf's buy path without the phone UI:
// Shelf API picks the issuer -> Jupiter quote + swap -> sign with a local keypair -> send -> poll to a terminal state -> read the token balance.
// usage: node scripts/proof-buy.mjs <keypair.json> <rwa-id> <usd>
import { readFileSync } from 'node:fs'
import {
  createKeyPairFromBytes,
  getAddressFromPublicKey,
  getBase64Encoder,
  getBase64EncodedWireTransaction,
  getTransactionDecoder,
  signTransaction,
  getSignatureFromTransaction,
} from '@solana/kit'

const [keyPath, assetId = 'coca-cola', usd = '0.1'] = process.argv.slice(2)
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

const kp = await createKeyPairFromBytes(new Uint8Array(JSON.parse(readFileSync(keyPath, 'utf8'))))
const owner = await getAddressFromPublicKey(kp.publicKey)
const asset = await (await fetch(`https://shelf-api-rose.vercel.app/api/asset?id=${assetId}`)).json()
const issuer = asset.issuers.find((i) => i.mint === asset.best)
if (!issuer) throw new Error('Shelf found no routable issuer')
console.log(`owner ${owner}\nbuying $${usd} of ${issuer.symbol} (${issuer.issuer}) mint ${issuer.mint}`)

const amount = Math.round(Number(usd) * 1e6)
const quote = await (
  await fetch(
    `https://lite-api.jup.ag/swap/v1/quote?inputMint=${USDC}&outputMint=${issuer.mint}&amount=${amount}&slippageBps=100`,
  )
).json()
if (!quote.outAmount) throw new Error('no quote: ' + JSON.stringify(quote))
const mult = Number.isFinite(issuer.multiplier) && issuer.multiplier > 0 ? issuer.multiplier : null
const shares = (rawUi) => (mult === null ? 'unknown (multiplier unread)' : rawUi * mult)
console.log(
  `quote out ${shares(quote.outAmount / 10 ** issuer.decimals)} ${issuer.symbol} shares, impact ${(quote.priceImpactPct * 100).toFixed(3)}%`,
)

const swap = await (
  await fetch('https://lite-api.jup.ag/swap/v1/swap', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      quoteResponse: quote,
      userPublicKey: owner,
      dynamicComputeUnitLimit: true,
      prioritizationFeeLamports: { priorityLevelWithMaxLamports: { maxLamports: 20000, priorityLevel: 'medium' } },
    }),
  })
).json()
if (!swap.swapTransaction) throw new Error('no swap tx: ' + JSON.stringify(swap))
const signed = await signTransaction(
  [kp],
  getTransactionDecoder().decode(getBase64Encoder().encode(swap.swapTransaction)),
)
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
