import { handle, send } from '../lib/cg.js'
import { getAsset } from '../lib/asset.js'
import { buyer } from '../lib/countries.js'
import { asksV1, outdated, SELLER_NOTE } from '../lib/app.js'

export default handle(async (req, res) => {
  const id = String(req.query.id || '')
  if (!/^[a-z0-9-]{1,80}$/.test(id)) return send(res, 400, { error: 'id must be a CoinGecko RWA id' }, 0)
  const old = outdated(req)
  const asset = await getAsset(id, buyer(req), old)
  if (old && asksV1(req)) asset.name += SELLER_NOTE
  // The answer depends on the caller's country, so a shared cache would hand one country's answer to another.
  res.setHeader('Cache-Control', 'private, no-store')
  res.status(200).json(asset)
})
