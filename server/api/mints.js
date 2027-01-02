import { handle, send } from '../lib/cg.js'
import { mintIndex } from '../lib/wallet.js'

// Every stock token mint of the catalog. The app asks for this list and sends the wallet route only the mints on it,
// so nothing else a wallet holds leaves the phone.
export default handle(async (_req, res) => {
  send(res, 200, { mints: [...(await mintIndex()).keys()] }, 3600)
})
