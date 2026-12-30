import assert from 'node:assert/strict'
import { test } from 'node:test'
import country from '../api/country.js'
import basket from '../api/basket.js'
import { BLOCKED_COUNTRIES } from '../lib/basket.js'

const call = async (route, headers, query = {}) => {
  const out = { headers: {} }
  const res = {
    setHeader: (k, v) => (out.headers[k.toLowerCase()] = v),
    status: (s) => ((out.status = s), res),
    json: (b) => ((out.body = b), res),
  }
  await route({ headers, query }, res)
  return out
}

test('country route: blocked 451, allowed 200, unreadable 503, and every answer is no-store', async () => {
  for (const c of BLOCKED_COUNTRIES) {
    const r = await call(country, { 'x-vercel-ip-country': c })
    assert.deepEqual([r.status, r.body.country], [451, c])
    assert.equal(r.headers['cache-control'], 'no-store')
  }
  for (const c of ['IN', 'DE', 'in']) {
    const r = await call(country, { 'x-vercel-ip-country': c })
    assert.deepEqual([r.status, r.body.country], [200, c.toUpperCase()])
    assert.equal(r.headers['cache-control'], 'no-store')
  }
  for (const h of [{}, { 'x-vercel-ip-country': '' }, { 'x-vercel-ip-country': '  ' }]) {
    const r = await call(country, h)
    assert.equal(r.status, 503)
    assert.equal(r.headers['cache-control'], 'no-store')
  }
})

test('US territories are blocked, and nothing beyond the owner list is', () => {
  assert.deepEqual([...BLOCKED_COUNTRIES].sort(), ['AS', 'AU', 'CA', 'GB', 'GU', 'MP', 'PR', 'US', 'VI'])
})

test('basket route refuses a US territory before any lookup', async () => {
  for (const c of ['PR', 'GU', 'VI', 'AS', 'MP']) {
    const r = await call(basket, { 'x-vercel-ip-country': c }, { ids: 'netflix', micros: '2000000' })
    assert.equal(r.status, 451, c)
  }
})
