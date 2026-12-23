import { handle, send } from '../lib/cg.js'
import { BLOCKED_COUNTRIES, getBasket, parseBasket } from '../lib/basket.js'

// A 200 here would be cached by country-blind CDN keys and reach a blocked country, so no response is shared-cached.
export default handle(async (req, res) => {
  const country = String(req.headers?.['x-vercel-ip-country'] ?? '').trim().toUpperCase()
  if (BLOCKED_COUNTRIES.includes(country)) return send(res, 451, { error: 'Stockpile baskets are not available in your country', country }, 0)
  const basket = parseBasket(req.query)
  if (basket.error) return send(res, 400, { error: basket.error }, 0)
  send(res, 200, await getBasket(basket), 0)
})
