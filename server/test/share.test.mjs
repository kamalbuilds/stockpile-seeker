import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

import share from '../api/s.js'

const call = async (b, country) => {
  const out = { headers: {} }
  const res = {
    setHeader: (k, v) => (out.headers[k.toLowerCase()] = v),
    status: (s) => ((out.status = s), res),
    send: (body) => ((out.body = body), res),
  }
  await share({ query: { b }, headers: country ? { 'x-vercel-ip-country': country } : {} }, res)
  return out
}
const rows = (html) => [...html.matchAll(/<li><b>(.*?)<\/b>/g)].map((m) => m[1])

test('the page names only catalog companies, at most five, whatever the link says', async () => {
  assert.deepEqual(rows((await call('coca-cola,<script>alert(1)</script>,netflix,netflix,__proto__,sp500,nope', 'DE')).body), ['Coca-Cola', 'Netflix', 'S&#38;P 500 index'])
  assert.equal((await call('<script>alert(1)</script>', 'DE')).body.includes('<script>'), false)
  assert.equal(rows((await call('apple,nvidia,netflix,coca-cola,amazon,walmart,nike', 'DE')).body).length, 5)
  assert.deepEqual(rows((await call(undefined, 'DE')).body), [])
})

test('the download link is offered only where the app is offered, and no cache keeps the page', async () => {
  for (const c of ['US', 'GB', 'CA', 'AU', 'PR', undefined]) {
    const r = await call('netflix', c)
    assert.equal(r.body.includes('releases/latest'), false, String(c))
    assert.equal(r.headers['cache-control'], 'no-store')
  }
  assert.equal((await call('netflix', 'DE')).body.includes('releases/latest'), true)
})

test('App Links: the site vouches for the app package and its release certificate, and the app asks for the same host and path', () => {
  const [link] = JSON.parse(readFileSync(new URL('../public/.well-known/assetlinks.json', import.meta.url)))
  const app = JSON.parse(readFileSync(new URL('../../app.json', import.meta.url))).expo.android
  assert.equal(link.target.package_name, app.package)
  // The private release key, and only it: the debug key is public, so an app signed with it must never be able to claim the link.
  assert.deepEqual(link.target.sha256_cert_fingerprints.map((f) => f.replaceAll(':', '').toLowerCase()), ['1b7b0f442ce8be224874752d762e707a2c9fe92b2035a5c80e4c48e13a283820'])
  assert.deepEqual(app.intentFilters[0].data, [{ scheme: 'https', host: 'shelf-api-rose.vercel.app', path: '/s' }])
  assert.equal(app.intentFilters[0].autoVerify, true)
})
