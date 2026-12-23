import { handle, send } from '../lib/cg.js'
import { getBasket, parseBasket } from '../lib/basket.js'

export default handle(async (req, res) => {
  const basket = parseBasket(req.query)
  if (basket.error) return send(res, 400, { error: basket.error }, 0)
  send(res, 200, await getBasket(basket), 10)
})
