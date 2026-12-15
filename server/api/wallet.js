import { handle, send } from '../lib/cg.js'
import { B58 } from '../lib/insights.js'
import { getWallet } from '../lib/wallet.js'

export default handle(async (req, res) => {
  const address = String(req.query.address || '')
  if (!B58.test(address)) return send(res, 400, { error: 'address must be a Solana wallet address' }, 0)
  send(res, 200, await getWallet(address), 30)
})
