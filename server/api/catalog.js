import { handle, send } from '../lib/cg.js'
import { catalog } from '../lib/match.js'

export default handle(async (_req, res) => {
  send(res, 200, { companies: Object.entries(catalog).map(([id, c]) => ({ id, ...c })) }, 3600)
})
