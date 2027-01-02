import { handle, send } from '../lib/cg.js'
import { getAsset } from '../lib/asset.js'
import { buyer } from '../lib/countries.js'
import { outdated } from '../lib/app.js'

export default handle(async (req, res) => {
  const id = String(req.query.id || '')
  if (!/^[a-z0-9-]{1,80}$/.test(id)) return send(res, 400, { error: 'id must be a CoinGecko RWA id' }, 0)
  const asset = await getAsset(id, buyer(req), outdated(req))
  // The answer depends on the caller's country, so a shared cache would hand one country's answer to another.
  res.setHeader('Cache-Control', 'private, no-store')
  res.status(200).json(asset)
})
