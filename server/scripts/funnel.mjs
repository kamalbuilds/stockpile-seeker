// Prints the funnel and the third Friday repeat rate.
// Live:    BLOB_READ_WRITE_TOKEN=... node scripts/funnel.mjs
// On file: node scripts/funnel.mjs --file paths.txt [--today 2027-02-01]
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'

import { funnel, PREFIX } from '../lib/usage.js'

const { values } = parseArgs({ options: { file: { type: 'string' }, today: { type: 'string' } } })

async function stored() {
  const { list } = await import('@vercel/blob')
  const paths = []
  let cursor
  do {
    const page = await list({ prefix: PREFIX, limit: 1000, cursor })
    paths.push(...page.blobs.map((b) => b.pathname))
    cursor = page.hasMore ? page.cursor : undefined
  } while (cursor)
  return paths
}

const paths = values.file ? readFileSync(values.file, 'utf8').split('\n').filter(Boolean) : await stored()
const f = funnel(paths, values.today ?? new Date().toISOString().slice(0, 10))
const repeat = (r) => (r.rate === null ? 'no closed week yet' : `${r.bought} of ${r.eligible} (${Math.round(r.rate * 100)}%)`) + `, ${r.open} still open`

console.log(`Only people who agreed to be counted. This is not the number of installs.
Steps count from the moment a person agreed. Anyone who switched counts off is no longer here.

Agreed, with a step sent  ${f.agreed}
First scan                ${f.firstScan}
First basket reviewed     ${f.basketReviewed}
First basket bought       ${f.basketBought}
Bought the second Friday  ${repeat(f.secondFriday)}
Bought the third Friday   ${repeat(f.thirdFriday)}
Tapped share              ${f.shareTapped}
Opened a shared link      ${f.linkOpened}`)
