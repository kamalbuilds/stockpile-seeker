import catalog from './catalog.json' with { type: 'json' }
import { GENERIC, NEVER } from './words.js'

export { catalog }

const norm = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/’/g, "'").replace(/[^a-z0-9&' ]+/g, ' ').replace(/\s+/g, ' ').trim()

const aliases = Object.entries(catalog)
  .flatMap(([id, c]) => [c.name, ...c.brands].map((b) => ({ id, alias: norm(b) })))
  .sort((a, b) => b.alias.length - a.alias.length)

const CORPORATE = /\b(inc|incorporated|corp|corporation|co|company|ltd|limited|plc|holdings?|group|llc|sa|ag|nv|the)\b/g
const bare = (s) => s.replace(CORPORATE, ' ').replace(/\s+/g, ' ').trim()

// Only what the maker states about itself: the brand owner and the brand list. A product title is never evidence,
// it names flavours and fruit. Longest alias wins, on word boundaries, so "Scott" never hits "Prescott".
export function matchCompany(owner, brand) {
  for (const text of [owner, brand].filter(Boolean)) {
    const segments = String(text).split(/[,;]/).map(norm).filter(Boolean)
    const hit = aliases.find(
      ({ id, alias }) =>
        !NEVER.includes(id) &&
        segments.some((s) => (GENERIC.includes(alias) ? s === alias || bare(s) === alias : ` ${s} `.includes(` ${alias} `))),
    )
    if (hit) return { id: hit.id, ...catalog[hit.id], matchedOn: hit.alias }
  }
  return null
}

export function searchCompanies(q) {
  const n = norm(q)
  if (!n) return []
  const ids = new Set(aliases.filter(({ alias }) => alias.startsWith(n) || alias.includes(` ${n}`)).map((a) => a.id))
  return [...ids].slice(0, 20).map((id) => ({ id, ...catalog[id] }))
}
