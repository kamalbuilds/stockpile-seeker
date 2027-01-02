import { GENERIC, NEVER } from '../../../../server/lib/words.js'

export interface StatementCompany {
  id: string
  name: string
  brands: string[]
  onSolana?: boolean
}

export interface StatementRow<C extends StatementCompany> {
  merchant: string
  amountCents: number
  date: string | null
  company: C | null
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MONTH_WORDS =
  /^(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sep(t|tember)?|oct(ober)?|nov(ember)?|dec(ember)?)\.?$/i
const SYMBOLS = '$€£₹¥₩₽₺₫₪'
export const CURRENCIES = [
  'USD',
  'EUR',
  'GBP',
  'INR',
  'AED',
  'SGD',
  'JPY',
  'NZD',
  'BRL',
  'MXN',
  'ZAR',
  'CHF',
  'SEK',
  'NOK',
  'DKK',
  'PLN',
  'TRY',
  'PHP',
  'IDR',
  'THB',
  'KRW',
  'VND',
  'NGN',
  'KES',
  'ARS',
  'CNY',
  'HKD',
  'CAD',
  'AUD',
  'RUB',
  'ILS',
  'CZK',
  'HUF',
  'MYR',
  'PKR',
  'BDT',
  'EGP',
  'SAR',
] as const
const CODES = CURRENCIES.join('|')
const CURRENCY_CODE = new RegExp('^(?:' + CODES + ')$', 'i')
// Statement furniture: never listed. Money in: payments to the card, refunds, salary, interest. Listed as skipped.
const FURNITURE =
  /\b(balance|opening|closing|summary|credit limit|available credit|minimum payment|payment due|amount due|due date|statement (period|date|balance|closing)|page \d)\b|^(sub|grand )?totals?( for| this| spend| charges| purchases| amount| due)?$/i
const MONEY_IN =
  /\b(payments? received|payment[- ]+thank|thank you|online payment|mobile payment|autopay|automatic payment|credit card payment|refunds?|reversals?|deposits?|payroll|salary|interest|cash ?back|credit (voucher|adjustment|memo)|chargeback)\b|^payments?$/i
// Not spending on a company. A company in the line wins over these words.
const RENT = /\b(rent|miete|loyer|alquiler|affitto|huur|landlord|lease|leasing|mortgage|hypothek)\b(?!\s*-?\s*a\s*-?\s*car)/i
const TRANSFER =
  /\b(transfers?|trf|xfer|[uü]berweisung|ueberweisung|virement|bonifico|transferencia|zelle|venmo|standing order|dauerauftrag|upi|neft|imps|rtgs)\b/i
const CASH = /\b(atm|cash (withdrawal|advance)|geldautomat|bargeld|barabhebung|retrait|prelievo|bancomat|withdrawal)\b/i
// Descriptors a bank prints instead of the brand.
const ALIASES: Record<string, string[]> = { amazon: ['amzn', 'amzn mktp'] }
// Bank descriptor noise around a merchant name.
const DESCRIPTOR = /(?<=^| )(com|bill|store|stores|online|payment|purchase|pos|www|\p{L}*\d[\p{L}\d]*)(?= |$)/gu
const CORPORATE = /\b(inc|incorporated|corp|corporation|co|company|ltd|limited|plc|holdings?|group|llc|sa|ag|nv|the)\b/g

const norm = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

interface Money {
  cents: number
  negative: boolean
  credit: boolean
}

// One whitespace-free token to cents. Needs two decimals or a currency mark, so store numbers and card digits never read as money.
function parseMoney(token: string, marked: boolean): Money | null {
  let t = token
  let negative = false
  if (/^\(.*\)$/.test(t)) {
    negative = true
    t = t.slice(1, -1)
  }
  if (/^[-+]/.test(t)) {
    negative = negative || t[0] === '-'
    t = t.slice(1)
  }
  if (t.endsWith('-')) {
    negative = true
    t = t.slice(0, -1)
  }
  let credit = false
  const cr = /^(.*\d)(CR|DR)$/i.exec(t)
  if (cr) {
    credit = cr[2].toUpperCase() === 'CR'
    t = cr[1]
  }
  let hadMark = marked
  const lead = /^(Rs\.?|[$€£₹¥₩₽₺₫₪]|R\$|[A-Za-z]{3})(?=\d)/i.exec(t)
  if (lead && (SYMBOLS.includes(lead[1]) || /^(rs\.?|r\$)$/i.test(lead[1]) || CURRENCY_CODE.test(lead[1]))) {
    hadMark = true
    t = t.slice(lead[1].length)
  }
  const trail = /(?<=\d)([$€£₹¥₩₽₺₫₪]|[A-Za-z]{3})$/.exec(t)
  if (trail && (SYMBOLS.includes(trail[1]) || CURRENCY_CODE.test(trail[1]))) {
    hadMark = true
    t = t.slice(0, -trail[1].length)
  }
  if (!/^(?:\d{1,3}(?:[.,]\d{3})+|\d{1,2}(?:,\d{2})+,\d{3}|\d+)(?:[.,]\d{2})?$/.test(t)) return null
  const dec = /^(.*\d)[.,](\d{2})$/.exec(t)
  const whole = (dec ? dec[1] : t).replace(/[.,]/g, '')
  if (whole.length > 10 || (!dec && !hadMark)) return null
  const cents = Number(whole) * 100 + (dec ? Number(dec[2]) : 0)
  return cents > 0 ? { cents, negative, credit } : null
}

interface RawDate {
  a: number
  b: number
  year: number | null
  ordered: boolean
}

const monthIndex = (s: string) => MONTHS.indexOf(s.slice(0, 3).toLowerCase())
const year4 = (s: string) => (s.length === 2 ? 2000 + Number(s) : Number(s))
const DAY = /^(\d{1,2})(?:st|nd|rd|th)?,?$/
const YEAR = /^\d{4},?$/

// Leading date tokens: ISO, d/m(/y), d.m.(y), "Dec 3", "3 Dec 2026". Returns how many tokens it used.
function takeDate(tokens: string[]): { date: RawDate; used: number } | null {
  const t = tokens[0]
  if (!t) return null
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t)
  if (m) return { date: { a: Number(m[3]), b: Number(m[2]), year: Number(m[1]), ordered: true }, used: 1 }
  m = /^(\d{1,2})([/-])(\d{1,2})(?:\2(\d{4}|\d{2}))?$/.exec(t)
  if (m) return { date: { a: Number(m[1]), b: Number(m[3]), year: m[4] ? year4(m[4]) : null, ordered: false }, used: 1 }
  m = /^(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})?$/.exec(t)
  if (m) return { date: { a: Number(m[1]), b: Number(m[2]), year: m[3] ? year4(m[3]) : null, ordered: false }, used: 1 }
  const year = tokens[2] && YEAR.test(tokens[2]) ? Number(tokens[2].replace(',', '')) : null
  const d1 = tokens[1] ? DAY.exec(tokens[1]) : null
  if (MONTH_WORDS.test(t) && d1)
    return { date: { a: Number(d1[1]), b: monthIndex(t) + 1, year, ordered: true }, used: year ? 3 : 2 }
  const d0 = DAY.exec(t)
  if (d0 && tokens[1] && MONTH_WORDS.test(tokens[1].replace(',', ''))) {
    return { date: { a: Number(d0[1]), b: monthIndex(tokens[1]) + 1, year, ordered: true }, used: year ? 3 : 2 }
  }
  return null
}

interface Parsed {
  merchant: string
  money: Money
  date: RawDate | null
}

// A delimited export row (CSV, semicolon, tab, pipe) whose first cell is a date.
function splitCells(line: string): string[] | null {
  const lead = /^\s*"?([^,;\t|"]{4,12})"?\s*([,;\t|])/.exec(line)
  if (!lead || !takeDate([lead[1].trim()])) return null
  const cells: string[] = []
  let cur = ''
  let quoted = false
  for (const ch of line) {
    if (ch === '"') quoted = !quoted
    else if (ch === lead[2] && !quoted) {
      cells.push(cur)
      cur = ''
    } else cur += ch
  }
  cells.push(cur)
  return cells
}

function parseLine(raw: string): Parsed | null {
  const line = raw.replace(/\xa0/g, ' ').replace(/[−–]/g, '-').trim()
  if (!line) return null
  const cells = splitCells(line)
  const tokens = (
    cells
      ? cells
          .map((c) => c.trim())
          .filter(Boolean)
          .join(' ')
      : line
  ).split(/\s+/)
  let at = 0
  let date: RawDate | null = null
  for (let n = 0; n < 2; n++) {
    const d = takeDate(tokens.slice(at))
    if (!d) break
    date ??= d.date
    at += d.used
  }
  const merchant: string[] = []
  let marked = false
  for (let i = at; i < tokens.length; i++) {
    const tok = tokens[i]
    if (SYMBOLS.includes(tok) || CURRENCY_CODE.test(tok) || /^rs\.?$/i.test(tok)) {
      marked = true
      continue
    }
    const money = parseMoney(tok, marked)
    if (money) {
      if (tokens[i + 1]?.toUpperCase() === 'CR') money.credit = true
      const text = merchant.join(' ').trim()
      return text ? { merchant: text, money, date } : null
    }
    marked = false
    const clean = tok.replace(/^\*+/, '')
    if (clean && !clean.startsWith('#') && !/^\d{3,}$/.test(clean)) merchant.push(clean)
  }
  return null
}

function resolveDate(d: RawDate, dayFirst: boolean, now: number): string | null {
  const [day, month] = d.ordered || dayFirst ? [d.a, d.b] : [d.b, d.a]
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  let year = d.year
  if (year === null) {
    year = new Date(now).getFullYear()
    if (new Date(year, month - 1, day).getTime() > now + 7 * 86_400_000) year -= 1
  }
  const check = new Date(year, month - 1, day)
  if (check.getMonth() !== month - 1 || check.getDate() !== day) return null
  return year + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0')
}

const generic = new Set(GENERIC.map((w) => norm(w)))

function matchCompany<C extends StatementCompany>(merchant: string, companies: readonly C[]): C | null {
  const text = ' ' + norm(merchant) + ' '
  const compact = text.replace(/ /g, '')
  const whole = text.replace(DESCRIPTOR, ' ').replace(CORPORATE, ' ').replace(/ +/g, ' ').trim()
  let best: C | null = null
  let bestLen = 0
  for (const c of companies) {
    if (NEVER.includes(c.id)) continue
    const phrases = new Set<string>()
    for (const p of [c.name, ...c.brands, ...(ALIASES[c.id] ?? [])]) {
      const n = norm(p)
      const bare = n.replace(CORPORATE, ' ').replace(/ +/g, ' ').trim()
      for (const x of [n, bare]) if (x.length >= 3) phrases.add(x)
    }
    for (const p of phrases) {
      const flat = p.replace(/ /g, '')
      const hit = generic.has(p)
        ? whole === p
        : text.includes(' ' + p + ' ') || (flat.length >= 6 && compact.includes(flat))
      if (hit && (p.length > bestLen || (p.length === bestLen && best?.onSolana === false && c.onSolana !== false))) {
        best = c
        bestLen = p.length
      }
    }
  }
  return best
}

export type SkipReason = 'rent' | 'transfer' | 'cash' | 'money-in'

export interface SkippedLine {
  merchant: string
  amountCents: number
  date: string | null
  reason: SkipReason
}

export const SKIP_WORDS: Record<SkipReason, string> = {
  cash: 'Cash withdrawal, not spending on a company',
  'money-in': 'Money coming in, or a payment to your card',
  rent: 'Rent, not spending on a company',
  transfer: 'Transfer, not spending on a company',
}

export interface StatementScan<C extends StatementCompany> {
  rows: StatementRow<C>[]
  skipped: SkippedLine[]
}

// Pasted card or bank text to spending rows, plus the lines that were left out and why. Runs on device. Bank statements
// (mostly negative amounts) count the negative rows, card statements (mostly positive) count the positive rows; the
// other direction is money in. Rent, transfers and cash withdrawals are skipped unless the line names a company.
export function scanStatement<C extends StatementCompany>(
  text: string,
  companies: readonly C[],
  now = Date.now(),
): StatementScan<C> {
  const lines = text
    .split(/\r?\n/)
    .map(parseLine)
    .filter((r): r is Parsed => r !== null && /\p{L}{2}/u.test(r.merchant) && !FURNITURE.test(r.merchant))
  const moneyIn = (r: Parsed) => r.money.credit || MONEY_IN.test(r.merchant)
  const voters = lines.filter((r) => !moneyIn(r))
  const negatives = voters.filter((r) => r.money.negative).length
  const spendingIsNegative = negatives > voters.length - negatives
  const spending = voters.filter((r) => r.money.negative === spendingIsNegative)
  const numeric = spending.flatMap((r) => (r.date && !r.date.ordered ? [r.date] : []))
  const dayFirst = numeric.some((d) => d.a > 12) || !numeric.some((d) => d.b > 12)
  const rows: StatementRow<C>[] = []
  const skipped: SkippedLine[] = []
  for (const r of lines) {
    const date = r.date ? resolveDate(r.date, dayFirst, now) : null
    const company = moneyIn(r) || r.money.negative !== spendingIsNegative ? null : matchCompany(r.merchant, companies)
    const reason: SkipReason | null =
      moneyIn(r) || r.money.negative !== spendingIsNegative
        ? 'money-in'
        : company
          ? null
          : RENT.test(r.merchant)
            ? 'rent'
            : TRANSFER.test(r.merchant)
              ? 'transfer'
              : CASH.test(r.merchant)
                ? 'cash'
                : null
    if (reason) skipped.push({ merchant: r.merchant, amountCents: r.money.cents, date, reason })
    else rows.push({ merchant: r.merchant, amountCents: r.money.cents, date, company })
  }
  return { rows, skipped }
}

export function parseStatement<C extends StatementCompany>(
  text: string,
  companies: readonly C[],
  now = Date.now(),
): StatementRow<C>[] {
  return scanStatement(text, companies, now).rows
}

export type StatementPeriod = 'open' | 'next' | 'old'

// Which basket a dated row counts toward: the one open now, the one that opens next Friday, or one already closed.
// An undated row is saved as spent today, so it counts toward the next one.
export function periodOf(
  date: string | null,
  now: number,
  weeks: { openWeek: (ms: number) => string; weekKey: (ms: number) => string },
): StatementPeriod {
  if (!date) return 'next'
  const [y, m, d] = date.split('-').map(Number)
  const week = weeks.weekKey(new Date(y, m - 1, d, 12).getTime())
  if (week === weeks.openWeek(now)) return 'open'
  return week === weeks.weekKey(now) ? 'next' : 'old'
}

// The days each basket's spend covers, from the same Friday boundary periodOf uses: Fri to Thu before the open basket, then everything
// from the Friday it opened.
export function periodDays(now: number, weeks: { openWeek: (ms: number) => string }) {
  const [y, m, d] = weeks.openWeek(now).split('-').map(Number)
  const at = (shift: number) => {
    const x = new Date(y, m - 1, d + shift)
    return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0')
  }
  return { openFrom: at(-7), openTo: at(-1), nextFrom: at(0) }
}

const SYMBOL_CURRENCIES: Record<string, readonly string[]> = {
  '€': ['EUR'],
  '£': ['GBP'],
  '₹': ['INR'],
  '₩': ['KRW'],
  '₽': ['RUB'],
  '₺': ['TRY'],
  '₫': ['VND'],
  '₪': ['ILS'],
  Rs: ['INR', 'PKR'],
  '¥': ['JPY', 'CNY'],
  R$: ['BRL'],
  $: ['USD', 'CAD', 'AUD', 'NZD', 'SGD', 'HKD', 'MXN'],
}

export interface CurrencyCheck {
  kind: 'ok' | 'ask' | 'refused'
  // Currencies the statement shows, when it shows any.
  found: string[]
  message: string
}

const differs = (shown: string, currency: string) =>
  'This statement is in ' +
  shown +
  ', your spending currency is ' +
  currency +
  '. Amounts in different currencies are never added together.'

// What currency does the pasted text show? Every explicit code next to a number and every sign (€, ₹, Rs, R$, $ ...) is a claim,
// and the statement is only certain when the claims agree on one currency. A sign like "$" or "Rs" fits several currencies, and
// no mark at all fits none, so those ask. A statement in another currency, or one that mixes two, is refused: amounts in
// different currencies are never added.
export function checkStatementCurrency(text: string, currency: string): CurrencyCheck {
  const claims = new Map<string, readonly string[]>()
  const near = new RegExp(
    '(?<![A-Za-z])(' + CODES + ')\\s?[-(]?\\d|\\d\\s?(' + CODES + ')(?![A-Za-z])|currency\\W{0,4}(' + CODES + ')\\b',
    'gi',
  )
  for (const m of text.matchAll(near)) {
    const hit = m[1] ?? m[2] ?? m[3]
    // Lower case codes inside words are merchants, so only an upper case code or a currency header counts.
    if (hit === hit.toUpperCase() || m[3]) claims.set(hit.toUpperCase(), [hit.toUpperCase()])
  }
  for (const m of text.matchAll(/((?<![A-Za-z])rs\.?|R\$|[$€£₹¥₩₽₺₫₪])\s?\d|\d\s?([€£₹¥₩₽₺₫₪])/gi)) {
    const mark = /^rs/i.test(m[1] ?? '') ? 'Rs' : (m[1] ?? m[2])
    claims.set(mark, SYMBOL_CURRENCIES[mark])
  }
  if (!claims.size)
    return { kind: 'ask', found: [], message: 'This statement does not say which currency it is in. Pick the one it uses.' }
  let fits = [...claims.values()][0]
  for (const s of claims.values()) fits = fits.filter((c) => s.includes(c))
  if (!fits.length) {
    return {
      kind: 'refused',
      found: [...new Set([...claims.values()].flat())],
      message: 'This statement mixes ' + [...claims.keys()].join(' and ') + '. Paste one currency at a time.',
    }
  }
  if (!fits.includes(currency)) return { kind: 'refused', found: [...fits], message: differs(fits.join(' or '), currency) }
  return fits.length === 1
    ? { kind: 'ok', found: [...fits], message: '' }
    : {
        kind: 'ask',
        found: [...fits],
        message: 'The ' + [...claims.keys()].join(' and ') + ' sign could be ' + fits.join(', ') + '. Pick the currency this statement uses.',
      }
}

export type StatementRead<C extends StatementCompany> =
  | { kind: 'ok'; rows: StatementRow<C>[]; skipped: SkippedLine[] }
  | { kind: 'ask'; found: string[]; message: string }
  | { kind: 'refused'; found: string[]; message: string }

// The entry point for pasted text: checks the currency first, so rows in another currency never come back. chosen is the
// currency the user picked for a statement that did not say. It only lets rows through when it is the spending currency, and it
// never overrides a refusal.
export function readStatement<C extends StatementCompany>(
  text: string,
  companies: readonly C[],
  currency: string,
  { chosen, now = Date.now() }: { chosen?: string; now?: number } = {},
): StatementRead<C> {
  const check = checkStatementCurrency(text, currency)
  if (check.kind === 'ask' && chosen && chosen !== currency)
    return { kind: 'refused', found: [chosen], message: differs(chosen, currency) }
  if (check.kind === 'refused' || (check.kind === 'ask' && !chosen))
    return { kind: check.kind, found: check.found, message: check.message }
  return { kind: 'ok', ...scanStatement(text, companies, now) }
}
