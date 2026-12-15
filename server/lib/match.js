import catalog from './catalog.json' with { type: 'json' }

export { catalog }

const norm = (s) => s.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9&' ]+/g, ' ').replace(/\s+/g, ' ').trim()

const aliases = Object.entries(catalog)
  .flatMap(([id, c]) => [c.name, ...c.brands].map((b) => ({ id, alias: norm(b) })))
  .sort((a, b) => b.alias.length - a.alias.length)

// Longest alias wins, matched on word boundaries, so "Coca-Cola Zero" beats "Coke" and "Scott" never hits "Prescott".
export function matchCompany(...texts) {
  for (const text of texts.filter(Boolean)) {
    const hay = ` ${norm(text)} `
    const hit = aliases.find(({ alias }) => alias && hay.includes(` ${alias} `))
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
