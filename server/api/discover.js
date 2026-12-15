import { handle, send } from '../lib/cg.js'
import { getDiscover } from '../lib/wallet.js'

export default handle(async (_req, res) => {
  send(res, 200, { assets: await getDiscover() }, 120)
})
