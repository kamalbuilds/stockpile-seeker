import { handle, send } from '../lib/cg.js'
import { searchCompanies } from '../lib/match.js'

export default handle(async (req, res) => {
  const q = String(req.query.q || '').slice(0, 60)
  send(res, 200, { results: searchCompanies(q) }, 3600)
})
