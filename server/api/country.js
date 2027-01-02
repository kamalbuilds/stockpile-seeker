import { handle } from '../lib/cg.js'
import { buyer } from '../lib/countries.js'

// Read right before a buy. Answers for the caller's own IP (and the country chosen in the app, when sent), so nothing may
// store it. An unreadable country is refused like a blocked one: nothing is known, so nothing is allowed.
export default handle(async (req, res) => {
  const { country, refusal, issuers } = buyer(req)
  res.setHeader('Cache-Control', 'no-store')
  if (refusal === 'unknown') return res.status(503).json({ error: 'Your country could not be read' })
  if (refusal) return res.status(451).json({ error: 'Stockpile is not available in your country', country })
  res.status(200).json({ country, issuers })
})
