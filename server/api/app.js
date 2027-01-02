import { handle, send } from '../lib/cg.js'
import { appConfig } from '../lib/app.js'

export default handle(async (_req, res) => send(res, 200, appConfig(), 60))
