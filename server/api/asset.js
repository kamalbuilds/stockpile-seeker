import { handle, send } from '../lib/cg.js'
import { getAsset } from '../lib/asset.js'

export default handle(async (req, res) => {
  const id = String(req.query.id || '')
  if (!/^[a-z0-9-]{1,80}$/.test(id)) return send(res, 400, { error: 'id must be a CoinGecko RWA id' }, 0)
  send(res, 200, await getAsset(id), 30)
})
