import { handle, send } from '../lib/cg.js'
import { matchCompany } from '../lib/match.js'

const UA = 'Shelf/1.0 (Solana Seeker app)'
const OFF_HOSTS = ['world.openfoodfacts.org', 'world.openbeautyfacts.org', 'world.openproductsfacts.org']

async function json(url) {
  const r = await fetch(url, { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(6000) })
  return r.ok ? r.json() : null
}

async function fromOpenFacts(code) {
  for (const host of OFF_HOSTS) {
    const j = await json(`https://${host}/api/v2/product/${code}.json?fields=product_name,brands,brand_owner,image_front_small_url`).catch(() => null)
    if (j?.status === 1 && j.product) {
      const p = j.product
      return { name: p.product_name || null, brand: p.brands || null, owner: p.brand_owner || null, image: p.image_front_small_url || null, source: host }
    }
  }
  return null
}

async function fromUpcItemDb(code) {
  const j = await json(`https://api.upcitemdb.com/prod/trial/lookup?upc=${code}`).catch(() => null)
  const it = j?.items?.[0]
  return it ? { name: it.title || null, brand: it.brand || null, owner: null, image: it.images?.[0] || null, source: 'upcitemdb.com' } : null
}

export default handle(async (req, res) => {
  const code = String(req.query.code || '').replace(/\D/g, '')
  if (code.length < 8 || code.length > 14) return send(res, 400, { error: 'code must be an 8 to 14 digit barcode' }, 0)
  const product = (await fromOpenFacts(code)) || (await fromUpcItemDb(code))
  const company = product ? matchCompany(product.owner, product.brand, product.name) : null
  send(res, 200, { code, product, company }, 86400)
})
