import assert from 'node:assert/strict'
import { test } from 'node:test'

import { openWeek, weekKey } from './basket.ts'
import { checkStatementCurrency, parseStatement, periodDays, periodOf, readStatement, scanStatement } from './statement.ts'

const NOW = new Date(2026, 11, 20).getTime()
const companies = [
  { id: 'starbucks', name: 'Starbucks Corporation', brands: ['Starbucks'], onSolana: true },
  { id: 'netflix', name: 'Netflix, Inc.', brands: ['Netflix'], onSolana: true },
  { id: 'coca-cola', name: 'The Coca-Cola Company', brands: ['Coca-Cola', 'Coke'], onSolana: true },
  { id: 'uber', name: 'Uber Technologies', brands: ['Uber'], onSolana: false },
  { id: 'nike', name: 'Nike, Inc.', brands: ['Nike'], onSolana: true },
  { id: 'amazon', name: 'Amazon.com, Inc.', brands: ['Amazon'], onSolana: true },
]
const parse = (text) => parseStatement(text, companies, NOW)
const summary = (rows) => rows.map((r) => [r.company?.id ?? null, r.amountCents, r.date])

test('card statement: day first dates, store numbers and balance columns ignored', () => {
  const rows = parse(
    [
      '03/12 STARBUCKS #1234 SEATTLE WA 5.75 1,234.56',
      '04/12/2026 NETFLIX.COM 15.49',
      '2026-12-05 UBER *TRIP HELP.UBER.COM $12.40',
    ].join('\n'),
  )
  assert.deepEqual(summary(rows), [
    ['starbucks', 575, '2026-12-03'],
    ['netflix', 1549, '2026-12-04'],
    ['uber', 1240, '2026-12-05'],
  ])
})

test('bank export: quoted CSV, negative debits, deposits dropped', () => {
  const rows = parse(
    [
      '"2026-12-08","Starbucks Reserve","-9.99","100.00"',
      '"2026-12-09","SALARY ACME","2,500.00","2,600.00"',
      '2026-12-10,Netflix,-15.49,84.51',
    ].join('\n'),
  )
  assert.deepEqual(summary(rows), [
    ['starbucks', 999, '2026-12-08'],
    ['netflix', 1549, '2026-12-10'],
  ])
})

test('thousands and decimal separators in every convention', () => {
  const amounts = (t) => parse(t).map((r) => r.amountCents)
  assert.deepEqual(amounts('Nike 1,234.56'), [123456])
  assert.deepEqual(amounts('Nike 1.234,56'), [123456])
  assert.deepEqual(amounts('Nike 4,50'), [450])
  assert.deepEqual(amounts('Nike $1,200'), [120000])
  assert.deepEqual(amounts('Nike 12.00 EUR'), [1200])
  assert.deepEqual(amounts('Nike EUR 12.00'), [1200])
  assert.deepEqual(amounts('Nike 5.00\nAmazon 5.00\nNike (12.00)'), [500, 500])
})

test('month names, ordinals, and year inference never lands in the future', () => {
  const rows = parse(
    ['Dec 3 Starbucks 4.00', '3 Dec 2026 Netflix 5.00', 'Dec 28 Nike 6.00', 'Jan 2nd, 2026 Amazon 7.00'].join('\n'),
  )
  assert.deepEqual(
    rows.map((r) => r.date),
    ['2026-12-03', '2026-12-03', '2025-12-28', '2026-01-02'],
  )
})

test('a named month is never swapped by the numeric day and month order of the paste', () => {
  assert.deepEqual(
    parse('Mar 5 Nike 1.00\n5 Mar 2026 Nike 1.00\n25/03/2026 Nike 1.00').map((r) => r.date),
    ['2026-03-05', '2026-03-05', '2026-03-25'],
  )
  assert.deepEqual(
    parse('Mar 5 Nike 1.00\n5 Mar 2026 Nike 1.00\n03/25/2026 Nike 1.00').map((r) => r.date),
    ['2026-03-05', '2026-03-05', '2026-03-25'],
  )
})

test('day and month order is settled by the whole paste', () => {
  assert.deepEqual(
    parse('03/12/2026 Nike 1.00\n25/12/2026 Nike 1.00').map((r) => r.date),
    ['2026-12-03', '2026-12-25'],
  )
  assert.deepEqual(
    parse('03/12/2026 Nike 1.00\n12/25/2026 Nike 1.00').map((r) => r.date),
    ['2026-03-12', '2026-12-25'],
  )
})

test('junk, headers, payments, credits and totals produce no rows', () => {
  const junk = [
    '',
    '   ',
    'Statement period 01/12/2026 - 31/12/2026',
    'Date Description Amount Balance',
    'PAYMENT THANK YOU 500.00',
    'REFUND NIKE 20.00',
    'Starbucks 5.75 CR',
    'Total 1234.00',
    'Closing balance 1,000.00',
    'Page 2 of 3',
    'Call 800-555-0199 for help',
    'Card 4111 1111 1111 1111',
    '1234.56',
    'Nike 12',
    'Nike 12,3',
    '99999999999999.99 Nike',
  ].join('\n')
  assert.deepEqual(parse(junk), [])
})

test('mostly negative amounts mean a bank statement, mostly positive a card statement', () => {
  assert.deepEqual(
    summary(parse('Nike -10.00\nStarbucks -5.00\nAmazon 3.00')).map((r) => r[0]),
    ['nike', 'starbucks'],
  )
  assert.deepEqual(
    summary(parse('Nike 10.00\nStarbucks 5.00\nAmazon -3.00')).map((r) => r[0]),
    ['nike', 'starbucks'],
  )
})

test('company match uses whole words, longest phrase, corporate suffixes stripped', () => {
  const m = (s) => parse(s + ' 5.00')[0].company?.id ?? null
  assert.equal(m('THE COCA-COLA COMPANY'), 'coca-cola')
  assert.equal(m('COCACOLA BOTTLING'), 'coca-cola')
  assert.equal(m('SQ *NIKE FACTORY'), 'nike')
  assert.equal(m('NIKEVILLE HARDWARE'), null)
  assert.equal(m('Local Cafe'), null)
})

test('unmatched rows keep merchant text and amount for the user to assign', () => {
  const [row] = parse('05/12 Local Cafe #77 3.20')
  assert.equal(row.merchant, 'Local Cafe')
  assert.equal(row.amountCents, 320)
  assert.equal(row.company, null)
})

test('currency: an explicit code or a clear sign is checked against the one spending currency', () => {
  assert.equal(checkStatementCurrency('2026-12-03 Starbucks EUR 5.75', 'EUR').kind, 'ok')
  assert.equal(checkStatementCurrency('2026-12-03 Starbucks 5.75 EUR', 'EUR').kind, 'ok')
  assert.equal(checkStatementCurrency('Netflix €15.49', 'EUR').kind, 'ok')
  assert.equal(checkStatementCurrency('Netflix 15,49 €', 'EUR').kind, 'ok')
  assert.equal(checkStatementCurrency('Currency: INR\nNetflix 199.00', 'INR').kind, 'ok')
  assert.equal(checkStatementCurrency('Nike R$ 120,00', 'BRL').kind, 'ok')
  const other = checkStatementCurrency('Netflix £10.99', 'EUR')
  assert.equal(other.kind, 'refused')
  assert.deepEqual(other.found, ['GBP'])
  assert.match(other.message, /GBP.*EUR.*never added/)
  assert.equal(checkStatementCurrency('Netflix USD 15.49', 'EUR').kind, 'refused')
})

test('currency: a statement that mixes currencies is refused even when one of them is yours', () => {
  assert.equal(checkStatementCurrency('Netflix EUR 15.49\nUber USD 12.40', 'EUR').kind, 'refused')
  assert.equal(checkStatementCurrency('Netflix €15.49\nUber £12.40', 'EUR').kind, 'refused')
  assert.equal(checkStatementCurrency('Netflix €15.49\nUber $12.40', 'EUR').kind, 'refused')
})

test('currency: an ambiguous sign or no mark at all asks, and the answer lets the rows through', () => {
  const dollar = checkStatementCurrency('Netflix $15.49', 'SGD')
  assert.equal(dollar.kind, 'ask')
  assert.ok(dollar.found.includes('SGD') && dollar.found.includes('USD'))
  assert.equal(checkStatementCurrency('Netflix $15.49', 'EUR').kind, 'refused')
  assert.equal(checkStatementCurrency('Netflix ¥1500', 'INR').kind, 'refused')
  assert.equal(checkStatementCurrency('03/12 Netflix 15.49', 'EUR').kind, 'ask')
  const text = '03/12 Netflix 15.49\n04/12 Starbucks 5.75'
  assert.equal(readStatement(text, companies, 'EUR', { now: NOW }).kind, 'ask')
  const ok = readStatement(text, companies, 'EUR', { chosen: 'EUR', now: NOW })
  assert.equal(ok.kind, 'ok')
  assert.deepEqual(
    ok.rows.map((r) => [r.company.id, r.amountCents]),
    [
      ['netflix', 1549],
      ['starbucks', 575],
    ],
  )
})

test('currency: a chosen currency never overrides a refusal, and a refusal returns no rows', () => {
  const r = readStatement('Netflix USD 15.49\nStarbucks USD 5.75', companies, 'EUR', { chosen: 'EUR', now: NOW })
  assert.equal(r.kind, 'refused')
  assert.equal(r.rows, undefined)
  assert.equal(readStatement('Netflix EUR 15.49\nStarbucks EUR 5.75', companies, 'EUR', { now: NOW }).kind, 'ok')
})

test('currency: a code-like word inside a merchant is not a currency', () => {
  assert.equal(checkStatementCurrency('Try again cafe 5.75\nEurope Trip 12.00', 'EUR').kind, 'ask')
  assert.equal(checkStatementCurrency('Netflix 15.49 eur', 'EUR').kind, 'ask')
})

const INDIAN = [
  '18/12/2026 AMAZON PAY INDIA Rs 1,299.00 Dr',
  '18/12/2026 NETFLIX COM Rs. 649.00 Dr',
  '19/12/2026 NIKE STORE Rs.12,34,567.00 Dr',
  '19/12/2026 SALARY CREDIT Rs 85,000.00 Cr',
].join('\n')

test('currency: Rs, Rs. and the rupee sign read as rupees, never as an unmarked amount', () => {
  const rows = scanStatement(INDIAN, companies, NOW).rows
  assert.deepEqual(
    rows.map((r) => [r.merchant, r.company?.id, r.amountCents]),
    [
      ['AMAZON PAY INDIA', 'amazon', 129900],
      ['NETFLIX COM', 'netflix', 64900],
      ['NIKE STORE', 'nike', 123456700],
    ],
  )
  assert.equal(checkStatementCurrency('Netflix INR 649.00', 'INR').kind, 'ok')
  assert.equal(checkStatementCurrency('Netflix ₹649.00', 'INR').kind, 'ok')
  assert.equal(checkStatementCurrency('Netflix Rs.649', 'INR').kind, 'ask')
  assert.deepEqual(checkStatementCurrency('Netflix Rs 649.00', 'INR').found, ['INR', 'PKR'])
})

test('currency: an Indian statement is never counted as euros', () => {
  for (const text of [INDIAN, 'Netflix INR 649.00', 'Netflix ₹649.00']) {
    const r = readStatement(text, companies, 'EUR', { chosen: 'EUR', now: NOW })
    assert.equal(r.kind, 'refused')
    assert.equal(r.rows, undefined)
  }
  assert.equal(readStatement(INDIAN, companies, 'INR', { now: NOW }).kind, 'ask')
  const ok = readStatement(INDIAN, companies, 'INR', { chosen: 'INR', now: NOW })
  assert.equal(ok.kind, 'ok')
  assert.equal(ok.rows.length, 3)
})

test('currency: a code or Rs beside a conflicting sign is a mixed statement', () => {
  assert.equal(checkStatementCurrency('Netflix Rs 649.00\nUber $12.40', 'INR').kind, 'refused')
  assert.equal(checkStatementCurrency('Netflix INR 649.00\nUber €12.40', 'INR').kind, 'refused')
  assert.equal(checkStatementCurrency('Netflix EUR 15.49\nUber €12.40', 'EUR').kind, 'ok')
  assert.match(checkStatementCurrency('Netflix INR 649.00\nUber €12.40', 'INR').message, /INR and €/)
})

test('currency: when the statement does not say, only the picked currency counts and it must be the spending one', () => {
  const text = '03/12 Netflix 15.49\n04/12 Starbucks 5.75'
  const ask = readStatement(text, companies, 'EUR', { now: NOW })
  assert.equal(ask.kind, 'ask')
  assert.deepEqual(ask.found, [])
  assert.equal(readStatement(text, companies, 'EUR', { chosen: 'EUR', now: NOW }).kind, 'ok')
  const other = readStatement(text, companies, 'EUR', { chosen: 'INR', now: NOW })
  assert.equal(other.kind, 'refused')
  assert.equal(other.rows, undefined)
  assert.match(other.message, /INR.*EUR.*never added/)
  assert.equal(readStatement('Netflix $15.49', companies, 'SGD', { chosen: 'SGD', now: NOW }).kind, 'ok')
  assert.equal(readStatement('Netflix $15.49', companies, 'SGD', { chosen: 'USD', now: NOW }).kind, 'refused')
})

const scan = (text) => scanStatement(text, companies, NOW)
const skippedOf = (s) => s.skipped.map((x) => [x.merchant, x.amountCents, x.reason])

test('a merchant with "payments" in its name is spending, not a card payment', () => {
  const s = scan('03/12 ZALANDO PAYMENTS -79,95\n04/12 Starbucks -5,75')
  assert.deepEqual(s.rows.map((r) => [r.merchant, r.amountCents]), [['ZALANDO PAYMENTS', 7995], ['Starbucks', 575]])
})

test('rent, transfers and cash withdrawals are not spending on a company: skipped and listed with a reason', () => {
  const s = scan(
    [
      '01/12 LASTSCHRIFT MIETE -980,00',
      '02/12 Starbucks -5,75',
      '03/12 UEBERWEISUNG Max Mustermann -50,00',
      '04/12 ATM WITHDRAWAL BERLIN -100,00',
      '05/12 Zelle payment to Sam -20,00',
      '06/12 Netflix -15,49',
    ].join('\n'),
  )
  assert.deepEqual(s.rows.map((r) => r.company?.id), ['starbucks', 'netflix'])
  assert.deepEqual(skippedOf(s), [
    ['LASTSCHRIFT MIETE', 98000, 'rent'],
    ['UEBERWEISUNG Max Mustermann', 5000, 'transfer'],
    ['ATM WITHDRAWAL BERLIN', 10000, 'cash'],
    ['Zelle payment to Sam', 2000, 'transfer'],
  ])
})

test('a company in the line wins over a transfer or rent word', () => {
  const s = scan('UPI-STARBUCKS 120.00\nHertz rent a car 50.00')
  assert.deepEqual(s.rows.map((r) => r.company?.id ?? null), ['starbucks', null])
  assert.deepEqual(s.skipped, [])
})

test('refunds, credits and money coming in are listed as skipped, statement furniture is not', () => {
  const s = scan(
    ['REFUND NIKE 20.00', 'Starbucks 5.75 CR', 'PAYMENT THANK YOU 500.00', 'Total 1234.00', 'Closing balance 1,000.00', 'Nike 10.00'].join('\n'),
  )
  assert.deepEqual(s.rows.map((r) => r.company?.id), ['nike'])
  assert.deepEqual(skippedOf(s).map((x) => x[2]), ['money-in', 'money-in', 'money-in'])
})

test('a deposit on a bank statement is skipped as money in', () => {
  const s = scan('"2026-12-08","Starbucks Reserve","-9.99","100.00"\n"2026-12-09","SALARY ACME","2,500.00","2,600.00"')
  assert.equal(s.rows.length, 1)
  assert.deepEqual(skippedOf(s), [['SALARY ACME', 250000, 'money-in']])
})

test('Amazon marketplace descriptors match Amazon', () => {
  const [row] = parse('03/12 AMZN Mktp US*2K4 19.99')
  assert.equal(row.company?.id, 'amazon')
})

test('parseStatement keeps returning only the spending rows', () => {
  assert.equal(parse('MIETE 500.00\nNike 10.00').length, 1)
})

test('periodOf bins a date into the basket open now, the next one, or too old', () => {
  // NOW is Sunday 20 Dec 2026. The open basket is the Friday 18 Dec one, the next opens Friday 25 Dec.
  const when = (iso) => periodOf(iso, NOW, { openWeek, weekKey })
  assert.equal(when('2026-12-17'), 'open')
  assert.equal(when('2026-12-11'), 'open')
  assert.equal(when('2026-12-10'), 'old')
  assert.equal(when('2026-12-18'), 'next')
  assert.equal(when('2026-12-20'), 'next')
  assert.equal(when('2025-12-28'), 'old')
  assert.equal(when(null), 'next')
})

test('periodDays: the dates the copy states are exactly the dates periodOf bins into each basket', () => {
  const day = (ms) => new Date(ms).getDay()
  for (let i = 0; i < 14; i++) {
    const now = new Date(2026, 11, 14 + i, 15).getTime()
    const d = periodDays(now, { openWeek })
    const when = (iso) => periodOf(iso, now, { openWeek, weekKey })
    const [y, m, dd] = d.openFrom.split('-').map(Number)
    const before = new Date(y, m - 1, dd - 1)
    const beforeIso = before.getFullYear() + '-' + String(before.getMonth() + 1).padStart(2, '0') + '-' + String(before.getDate()).padStart(2, '0')
    assert.equal(when(beforeIso), 'old', 'day before ' + d.openFrom + ' at ' + day(now))
    assert.equal(when(d.openFrom), 'open')
    assert.equal(when(d.openTo), 'open')
    assert.equal(when(d.nextFrom), 'next')
    assert.equal(new Date(...d.nextFrom.split('-').map((x, k) => (k === 1 ? Number(x) - 1 : Number(x)))).getDay(), 5)
  }
  assert.deepEqual(periodDays(NOW, { openWeek }), { openFrom: '2026-12-11', openTo: '2026-12-17', nextFrom: '2026-12-18' })
})
