import assert from 'node:assert/strict'
import { test } from 'node:test'
import country from '../api/country.js'
import basket from '../api/basket.js'
import { BLOCKED_COUNTRIES, buyer, issuerAllowed, ISSUERS, LISTS, UKRAINE } from '../lib/countries.js'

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
const from = (c, region) => ({ 'x-vercel-ip-country': c, ...(region ? { 'x-vercel-ip-country-region': region } : {}) })

// Written out here on purpose, from the two issuer pages read on 2027-01-02 plus the product decision: dropping a
// country from countries.js has to fail this file.
const BLOCKED = 'AF AS AU BY CA CC CD CF CH CU CX ET GB GU HM HT IN IQ IR KP LB LY ML MM MP MZ NF NG NI PH PR RU SD SO SS SY UM US VE VI YE ZW'.split(' ')
const EEA = 'AT BE BG HR CY CZ DK EE FI FR DE GR HU IS IE IT LV LI LT LU MT NL NO PL PT RO SK SI ES SE'.split(' ')
const LIMITED = [...EEA, 'AX', 'GF', 'GP', 'MQ', 'RE', 'YT', 'MF', 'SJ', 'BR', 'HK', 'MY', 'SG', 'CH', 'GB']
const ONDO_OUT = 'AF BY CA CU KP IR LY MM RU SO SS SD SY US PR GU VI AS MP UM VE'.split(' ')

test('every listed country is blocked on both routes, before any lookup', async () => {
  assert.deepEqual([...BLOCKED_COUNTRIES].sort(), BLOCKED)
  for (const c of BLOCKED) {
    const r = await call(country, from(c))
    assert.deepEqual([r.status, r.body.country, r.headers['cache-control']], [451, c, 'no-store'], c)
    assert.equal((await call(basket, from(c), { ids: 'netflix', micros: '2000000' })).status, 451, c)
  }
})

test('a country chosen in the app can only tighten the answer', async () => {
  assert.equal((await call(country, from('KE'), { country: 'IN' })).status, 451)
  assert.equal((await call(country, from('IN'), { country: 'KE' })).status, 451)
  assert.deepEqual((await call(country, from('KE'), { country: 'de' })).body.issuers, ['xStocks'])
  assert.deepEqual((await call(country, from('DE'), { country: 'KE' })).body.issuers, ['xStocks'])
  assert.deepEqual((await call(country, from('KE'), { country: 'AE' })).body.issuers, ['xStocks', 'Ondo Finance'])
})

test('an unknown country is refused: no header, a blank, a placeholder, Ukraine with no region', async () => {
  for (const h of [{}, from(''), from('  '), from('XX'), from('T1'), from('UA')]) {
    const r = await call(country, h)
    assert.equal(r.status, 503, JSON.stringify(h))
    assert.equal(r.headers['cache-control'], 'no-store')
    assert.equal((await call(basket, h, { ids: 'netflix', micros: '2000000' })).status, 503, JSON.stringify(h))
    assert.deepEqual(buyer({ headers: h, query: {} }).issuers, [])
  }
})

test('a region that is not an ISO code is unknown, and choosing Ukraine from elsewhere is unknown', async () => {
  for (const r of ['Kyiv', '99', 'none', '4'])  assert.equal((await call(country, from('UA', r))).status, 503, r)
  assert.equal((await call(country, from('KE'), { country: 'UA' })).status, 503)
  // A region header means Ukraine only for a request that is itself from Ukraine.
  assert.equal((await call(country, from('KE', '30'), { country: 'UA' })).status, 503)
  assert.equal((await call(country, from('UA', '30'), { country: 'UA' })).status, 200)
  assert.equal((await call(country, from('UA', '43'), { country: 'UA' })).status, 451)
  for (const c of ['JE', 'GG', 'IM', 'GI', 'KY']) assert.equal((await call(country, from(c))).status, 200, c)
})

test('the occupied regions of Ukraine are blocked, the rest of Ukraine is not', async () => {
  assert.deepEqual([...UKRAINE.regions].sort(), ['09', '14', '23', '40', '43', '65'])
  for (const r of UKRAINE.regions) assert.equal((await call(country, from('UA', r))).status, 451, r)
  assert.equal((await call(country, from('UA', '30'))).status, 200)
})

test('Ondo is never offered where Ondo limits or bars buyers; xStocks is offered in a limited country', () => {
  for (const c of [...LIMITED, ...ONDO_OUT]) assert.equal(issuerAllowed('Ondo Finance', c), false, c)
  for (const c of LIMITED.filter((c) => c !== 'GB' && c !== 'CH')) assert.equal(buyer({ headers: from(c), query: {} }).allows('xStocks'), true, c)
  assert.equal(issuerAllowed('Ondo Finance', 'KE'), true)
})

test('an issuer with no complete published list is never offered', () => {
  assert.deepEqual(Object.keys(ISSUERS), ['xStocks', 'Ondo Finance'])
  for (const name of ['Backpack Securities', 'Securitize', 'PreStocks', 'Republic', 'Tessera Tokenized Pre-IPO Assets', 'Paxos Global', 'Tether', 'Unknown issuer', 'constructor'])
    assert.equal(buyer({ headers: from('KE'), query: {} }).allows(name), false, name)
})

test('every list names its source and the date it was read', () => {
  for (const [name, l] of Object.entries(LISTS)) {
    assert.ok(l.source && /^\d{4}-\d{2}-\d{2}$/.test(l.read) && l.codes.every((c) => /^[A-Z]{2}$/.test(c)), name)
  }
})

test('Switzerland: the xStocks prospectus allows professional investors only, so nothing is sold there', async () => {
  assert.deepEqual(LISTS.backedProspectus.codes, ['CH'])
  assert.equal((await call(country, from('CH'))).status, 451)
  assert.equal((await call(country, from('KE'), { country: 'CH' })).status, 451)
  assert.deepEqual(buyer({ headers: from('CH'), query: {} }).issuers, [])
})
