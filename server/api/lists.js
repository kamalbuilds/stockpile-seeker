import { appConfig } from '../lib/app.js'
import { handle, send } from '../lib/cg.js'
import { catalog, searchCompanies } from '../lib/match.js'
import { mintIndex } from '../lib/wallet.js'

// Four small answers in one function, because Vercel's free plan runs at most twelve. vercel.json keeps their own addresses: /api/app, /api/catalog, /api/mints and /api/search.
const lists = {
  app: (res) => send(res, 200, appConfig(), 60),
  catalog: (res) => send(res, 200, { companies: Object.entries(catalog).map(([id, c]) => ({ id, ...c })) }, 3600),
  // Every stock token mint of the catalog. The app asks for this list and sends the wallet route only the mints on it, so nothing else a wallet holds leaves the phone.
  mints: async (res) => send(res, 200, { mints: [...(await mintIndex()).keys()] }, 3600),
  search: (res, q) => send(res, 200, { results: searchCompanies(String(q || '').slice(0, 60)) }, 3600),
}

export default handle(async (req, res) => {
  const list = String(req.query.list)
  if (!Object.hasOwn(lists, list)) return send(res, 404, { error: 'No such list' }, 0)
  await lists[list](res, req.query.q)
})
