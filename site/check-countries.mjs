// node site/check-countries.mjs [path/to/countries.js] : fails when the lists on /terms differ from the app and server rules.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { countryName } from '../src/features/basket/ui/countries.ts'

// Before the release branch merges, the default path is empty: read the file from that branch and say so.
function rules() {
  if (process.argv[2]) return resolve(process.argv[2])
  const merged = fileURLToPath(new URL('../server/lib/countries.js', import.meta.url))
  if (existsSync(merged)) return merged
  for (const ref of ['origin/main', 'kamalbuilds/stockpile-release']) {
    try {
      const source = execFileSync('git', ['show', `${ref}:server/lib/countries.js`], { cwd: fileURLToPath(new URL('.', import.meta.url)), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      const copy = join(mkdtempSync(join(tmpdir(), 'countries-')), 'countries.mjs')
      writeFileSync(copy, source)
      console.log(`reading server/lib/countries.js from ${ref}`)
      return copy
    } catch {}
  }
  console.log('FAIL no server/lib/countries.js here, on origin/main or on the release branch. Pass its path.')
  process.exit(1)
}
const { BLOCKED_COUNTRIES, ISSUERS, LISTS, UKRAINE } = await import(pathToFileURL(rules()))
const terms = readFileSync(new URL('terms/index.html', import.meta.url), 'utf8')

const shown = (id) =>
  [...(terms.match(new RegExp(`<ul class="countries" data-list="${id}">([\\s\\S]*?)</ul>`))?.[1] ?? '').matchAll(/<li>(.*?)<\/li>/g)].map((m) =>
    m[1].replaceAll('&amp;', '&'),
  )
const REGIONS = { 43: 'Crimea', 40: 'Sevastopol', '14': 'Donetsk', '09': 'Luhansk', 65: 'Kherson', 23: 'Zaporizhzhia' }
const ondoOnly = [...new Set(ISSUERS['Ondo Finance'].flatMap((n) => LISTS[n].codes))].filter((c) => !BLOCKED_COUNTRIES.includes(c))

const problems = []
for (const [id, want] of [
  ['blocked', BLOCKED_COUNTRIES.map(countryName)],
  ['ondo', ondoOnly.map(countryName)],
  ['ukraine', UKRAINE.regions.map((r) => REGIONS[r] ?? `unnamed region ${r}`)],
]) {
  const have = shown(id)
  for (const n of want) if (!have.includes(n)) problems.push(`${id}: ${n} is in the rules, missing on /terms`)
  for (const n of have) if (!want.includes(n)) problems.push(`${id}: ${n} is on /terms, not in the rules`)
}
const issuers = Object.keys(ISSUERS).join(', ')
if (issuers !== 'xStocks, Ondo Finance' || ISSUERS.xStocks.length) problems.push(`issuer rules changed (${issuers}): update /terms and this check`)
// The short mentions on the home page, listing and reviewer note name these.
for (const c of ['US', 'GB', 'CA', 'AU', 'IN']) if (!BLOCKED_COUNTRIES.includes(c)) problems.push(`${c} is named as restricted but no longer blocked`)

// The short mentions in running text: Switzerland is named as barred, and no barred country is offered xStocks.
for (const file of ['index.html', '../store/listing.md', '../store/reviewer-note.md']) {
  const text = readFileSync(new URL(file, import.meta.url), 'utf8')
  if (!text.includes('Switzerland')) problems.push(`${file}: Switzerland is barred but not named`)
  for (const s of text.split(/(?<=\.)\s/)) {
    if (!/Ondo tokens|xStocks tokens only/.test(s)) continue
    for (const c of BLOCKED_COUNTRIES) if (new RegExp(`\\b${countryName(c)}\\b`).test(s)) problems.push(`${file}: ${countryName(c)} is barred but described as Ondo-only`)
  }
}

for (const p of problems) console.log(`FAIL ${p}`)
console.log(problems.length ? `${problems.length} difference(s)` : `ok: /terms matches ${BLOCKED_COUNTRIES.length} blocked and ${ondoOnly.length} Ondo-only countries`)
process.exit(problems.length ? 1 : 0)
