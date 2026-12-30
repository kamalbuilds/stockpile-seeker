import { handle } from '../lib/cg.js'
import { BLOCKED_COUNTRIES } from '../lib/basket.js'

// Read right before a single buy. Answers for the caller's own IP, so nothing may store it: no-store, never a shared cache.
// An unreadable country is refused like a blocked one: nothing is known, so nothing is allowed.
export default handle(async (req, res) => {
  const country = String(req.headers?.['x-vercel-ip-country'] ?? '').trim().toUpperCase()
  res.setHeader('Cache-Control', 'no-store')
  if (!country) return res.status(503).json({ error: 'Your country could not be read' })
  if (BLOCKED_COUNTRIES.includes(country)) return res.status(451).json({ error: 'Stockpile is not available in your country', country })
  res.status(200).json({ country })
})
