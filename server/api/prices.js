import { cg, handle, send } from '../lib/cg.js'

export default handle(async (req, res) => {
  const ids = String(req.query.ids || '').split(',').filter((id) => /^[a-z0-9-]{1,80}$/.test(id)).slice(0, 40)
  const rows = await Promise.all(
    ids.map(async (id) => {
      const d = await cg(`/rwas/${id}?tokenized_market_data=true`, 60_000)
      return [id, Number(d.tokenized_market_data?.current_price) || null]
    }),
  )
  send(res, 200, { prices: Object.fromEntries(rows) }, 30)
})
