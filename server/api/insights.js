import { handle, send } from '../lib/cg.js'
import { B58, getInsights } from '../lib/insights.js'

export default handle(async (req, res) => {
  const { id = '', mint = '', pool = '', cur = '' } = req.query
  if (!/^[a-z0-9-]{1,80}$/.test(id)) return send(res, 400, { error: 'id must be a CoinGecko RWA id' }, 0)
  if (!B58.test(mint)) return send(res, 400, { error: 'mint must be a Solana address' }, 0)
  if (pool && !B58.test(pool)) return send(res, 400, { error: 'pool must be a Solana address' }, 0)
  if (cur && !/^[a-z]{3}$/.test(cur)) return send(res, 400, { error: 'cur must be a 3 letter currency code' }, 0)
  send(res, 200, await getInsights({ id, mint, pool, cur }), 20)
})
