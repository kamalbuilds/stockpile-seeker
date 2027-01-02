// Writes src/features/shelf/util/issuer-mints.ts: the exact token of each company that the app may buy, by issuer.
// A mint address cannot be copied. Everything else on a token can: whoever makes a token may name any mint authority, symbol or metadata on it, so those are checked here and never at buying time.
// A mint is written only when three sources agree: our service lists it, the chain shows the issuer's mint authority and "<symbol>x" or "<symbol>on", and Jupiter's token list has it verified under that symbol.
// usage: node scripts/issuer-mints.mjs          check the file, exit 1 when it differs
//        node scripts/issuer-mints.mjs --write  write it, then read the diff before committing
import { readFileSync, writeFileSync } from 'node:fs'
import { createSolanaRpc } from '@solana/kit'

const OUT = new URL('../src/features/shelf/util/issuer-mints.ts', import.meta.url)
const ISSUERS = {
  '7pt9tkctJPK7PPNQJ77GKg8ZffSF6QxoMiCFYHxrtaCj': ['xStocks', 'x'],
  '9foMHsSDq7nMg4WPusSz9eY7tyxyukqborA8GyU5cUxD': ['Ondo Finance', 'on'],
}
// The S&P 500 leg is not a company of the catalog, so its two tokens are named here and checked like the rest.
const INDEX = ['XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W', 'k18WJUULWheRkSpSquYGdNNmtuE2Vbw1hpuUi92ondo']
const json = async (url) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  if (!r.ok) throw new Error(`${r.status} from ${new URL(url).host}`)
  return r.json()
}
const catalog = JSON.parse(readFileSync(new URL('../server/lib/catalog.json', import.meta.url), 'utf8'))
const companies = [...Object.entries(catalog).map(([id, c]) => [id, c.symbol]), ['sp500', 'spy']]
const mints = [...(await json('https://shelf-api-rose.vercel.app/api/mints')).mints, ...INDEX]

const rpc = createSolanaRpc('https://api.mainnet-beta.solana.com')
const pins = new Map()
for (let i = 0; i < mints.length; i += 100) {
  const { value } = await rpc.getMultipleAccounts(mints.slice(i, i + 100), { encoding: 'jsonParsed' }).send()
  value.forEach((a, k) => {
    const info = a?.data?.parsed?.info
    const [issuer, suffix] = ISSUERS[info?.mintAuthority] ?? []
    if (!issuer) return
    const symbol = info.extensions?.find((e) => e.extension === 'tokenMetadata')?.state.symbol
    const company = companies.find(([, s]) => (s + suffix).toLowerCase() === symbol?.toLowerCase())?.[0]
    if (!company) throw new Error(`${symbol} (${mints[i + k]}) matches no company`)
    const row = pins.get(company) ?? pins.set(company, {}).get(company)
    if (row[issuer]) throw new Error(`two ${issuer} tokens for ${company}`)
    row[issuer] = { mint: mints[i + k], symbol }
  })
}
const all = [...pins.values()].flatMap((r) => Object.values(r))
for (let i = 0; i < all.length; i += 100) {
  const part = all.slice(i, i + 100)
  const listed = new Map((await json('https://api.jup.ag/tokens/v2/search?query=' + part.map((p) => p.mint).join(','))).map((t) => [t.id, t]))
  for (const p of part) {
    const t = listed.get(p.mint)
    if (!t?.isVerified || t.symbol !== p.symbol) throw new Error(`Jupiter does not list ${p.symbol} (${p.mint}) as verified`)
  }
}

const key = (k) => (/^[a-z_][a-z0-9_]*$/i.test(k) ? k : `'${k}'`)
const text = `// Made by scripts/issuer-mints.mjs, which says how each token was checked. Do not edit by hand.
// The app buys only these tokens, whatever our service answers. A company or token that is not here needs a new version of the app.
export const ISSUER_MINTS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
${[...pins]
  .sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([c, r]) => `  ${key(c)}: { ${Object.keys(r).sort().reverse().map((i) => `${key(i)}: '${r[i].mint}'`).join(', ')} },`)
  .join('\n')}
}
`
console.log(`${pins.size} companies, ${all.length} tokens, all three sources agree`)
if (process.argv.includes('--write')) writeFileSync(OUT, text)
else if (readFileSync(OUT, 'utf8') !== text) {
  console.log('issuer-mints.ts differs: run with --write and read the diff')
  process.exitCode = 1
}
