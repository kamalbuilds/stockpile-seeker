import { handle, send } from '../lib/cg.js'
import { getBasket, parseBasket } from '../lib/basket.js'
import { buyer } from '../lib/countries.js'
import { asksV1, outdated, UPDATE } from '../lib/app.js'

// A 200 here would be cached by country-blind CDN keys and reach a blocked country, so no response is shared-cached.
export default handle(async (req, res) => {
  const { country, refusal, allows } = buyer(req)
  if (refusal === 'unknown') return send(res, 503, { error: 'Your country could not be read' }, 0)
  if (refusal) return send(res, 451, { error: 'Stockpile baskets are not available in your country', country }, 0)
  if (outdated(req)) return send(res, 426, { error: UPDATE }, 0)
  const basket = parseBasket(req.query)
  if (basket.error) return send(res, 400, { error: basket.error }, 0)
  send(res, 200, await getBasket(basket, allows, asksV1(req)), 0)
})
