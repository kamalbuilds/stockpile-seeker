// Self-check: node check.mjs (needs COINGECKO_API_KEY). Exits non-zero on any failed assertion.
import assert from 'node:assert/strict'
import { matchCompany, searchCompanies } from './lib/match.js'
import { lastCloseMs, sessionAt } from './lib/session.js'
import { getAsset } from './lib/asset.js'

assert.equal(matchCompany('COCA-COLA SERVICES SA/NV')?.id, 'coca-cola')
assert.equal(matchCompany(null, 'Oreo', 'Oreo Original')?.id, 'mondelez-international')
assert.equal(matchCompany('Prescott Farms'), null)
assert.equal(matchCompany('Head & Shoulders')?.id, 'procter-gamble')
assert.ok(searchCompanies('nvid').some((c) => c.id === 'nvidia'))

const sat = Date.UTC(2026, 11, 12, 18) // Sat 13:00 ET
assert.equal(sessionAt(sat), 'CLOSED')
assert.equal(sessionAt(Date.UTC(2026, 11, 14, 15)), 'OPEN') // Mon 10:00 ET
assert.equal(new Date(lastCloseMs(sat)).toISOString(), '2026-12-11T21:00:00.000Z') // Fri 16:00 ET
assert.equal(new Date(lastCloseMs(Date.UTC(2026, 11, 28, 15))).toISOString(), '2026-12-24T21:00:00.000Z') // skips Christmas

const nv = await getAsset('nvidia')
assert.ok(nv.issuers.length >= 2, 'nvidia has several Solana issuers')
assert.ok(nv.best, 'a liquid issuer is picked')
assert.ok(nv.chart.length > 100 && nv.close, 'chart and last close present')
console.log(JSON.stringify({ ...nv, chart: nv.chart.length }, null, 1))
console.log('ALL CHECKS PASS')
