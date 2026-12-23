import assert from 'node:assert/strict'
import { test } from 'node:test'

import { COUNTRY_CODES, countryName, searchCountries } from './countries.ts'

test('every country has a real name, so Hermes without Intl.DisplayNames still shows words', () => {
  assert.ok(COUNTRY_CODES.length > 240)
  for (const c of COUNTRY_CODES) assert.ok(countryName(c).length > 2 && countryName(c) !== c, c)
  assert.equal(countryName('DE'), 'Germany')
  assert.equal(countryName('IN'), 'India')
  assert.equal(countryName('ZZ'), 'ZZ')
})

test('typing a name, a start of a name, a code or a common nickname finds the country', () => {
  const ids = (q) => searchCountries(q).map((c) => c.code)
  assert.equal(ids('Germany')[0], 'DE')
  assert.ok(ids('ger').includes('DE'))
  assert.equal(ids('de')[0], 'DE')
  assert.equal(ids('uk')[0], 'GB')
  assert.equal(ids('usa')[0], 'US')
  assert.equal(ids('deutschland')[0], 'DE')
  assert.equal(ids('  india ')[0], 'IN')
  assert.deepEqual(ids('qqqq'), [])
  assert.deepEqual(ids(''), [])
})

test('names that start with the text come before names that only contain it', () => {
  const ids = searchCountries('in', 300).map((c) => c.code)
  assert.ok(ids.indexOf('IN') < ids.indexOf('SG'))
})
