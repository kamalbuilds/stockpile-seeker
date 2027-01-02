// Who may buy what, in one place: the server and the app both import this file.
// Countries are ISO 3166-1 alpha-2. Only buying reads these rules: holdings can always be viewed and sold.

const BACKED = 'https://assets.backed.fi/legal-documentation/restricted-countries'
const ONDO = 'https://docs.ondo.finance/ondo-stocks/eligibility'

const list = (source, read, codes) => ({ source, read, codes: codes.split(' ') })

export const LISTS = {
  // Stockpile's own choice, on top of the issuers' lists. PR GU VI AS MP UM are US territories.
  stockpile: list('Stockpile product decision', '2027-01-02', 'US GB CA AU IN PR GU VI AS MP UM'),
  // xStocks: "Prohibited Countries" on the Backed page.
  backedProhibited: list(BACKED, '2027-01-02', 'IR KP SY US'),
  // xStocks: "Non-Serviceable Countries" on the Backed page. Its "Occupied regions of Ukraine" are UKRAINE below.
  backedNotServiced: list(BACKED, '2027-01-02', 'AF BY CF CD CU ET HT IQ LB LY ML MZ MM NI NG PH RU SO SS SD VE YE ZW'),
  // Ondo: "Jurisdiction-Based Prohibitions". Its Ukraine regions are UKRAINE below.
  ondoProhibited: list(ONDO, '2027-01-02', 'AF BY CA CU KP IR LY MM RU SO SS SD SY US PR GU VI AS MP UM VE'),
  // Ondo: "Jurisdiction-Based Restrictions". Buyers must prove they qualify, which the app cannot check:
  // Brazil, the European Economic Area (with the codes of its overseas parts), Hong Kong, Malaysia, Singapore,
  // Switzerland and the United Kingdom.
  ondoLimited: list(
    ONDO,
    '2027-01-02',
    'BR HK MY SG CH GB AT BE BG HR CY CZ DK EE FI FR DE GR HU IS IE IT LV LI LT LU MT NL NO PL PT RO SK SI ES SE AX GF GP MQ RE YT MF SJ',
  ),
}

// Both issuers bar parts of Ukraine: Crimea, Sevastopol, Donetsk, Luhansk, Kherson, Zaporizhzhia (ISO 3166-2:UA).
export const UKRAINE = { source: ONDO, read: '2027-01-02', regions: ['43', '40', '14', '09', '65', '23'] }

// Only these issuers can be bought, each with the lists that bar it beyond BLOCKED_COUNTRIES. Any other issuer the
// price data names (Backpack Securities, Securitize, PreStocks, Tessera, Republic, gold tokens) is shown, never bought:
// no complete published country list was found for it, or it needs an account check the app cannot do.
export const ISSUERS = {
  xStocks: [],
  'Ondo Finance': ['ondoProhibited', 'ondoLimited'],
}

export const BLOCKED_COUNTRIES = [
  ...new Set([...LISTS.stockpile.codes, ...LISTS.backedProhibited.codes, ...LISTS.backedNotServiced.codes]),
]

const code = (v) =>
  String(v ?? '')
    .trim()
    .toUpperCase()

// 'unknown', 'blocked' or null. An unknown place is refused: nothing is known, so nothing is allowed.
export function buyRefusal(country, region) {
  const c = code(country)
  if (!/^[A-Z]{2}$/.test(c) || c === 'XX') return 'unknown'
  if (BLOCKED_COUNTRIES.includes(c)) return 'blocked'
  if (c !== 'UA') return null
  const r = code(region)
  if (!r) return 'unknown'
  return UKRAINE.regions.includes(r) ? 'blocked' : null
}

export function issuerAllowed(issuer, country) {
  if (!Object.hasOwn(ISSUERS, issuer)) return false
  return !ISSUERS[issuer].some((name) => LISTS[name].codes.includes(code(country)))
}

// The request's own country from Vercel's IP headers, then the country the app user chose, when sent. Both must allow it.
export function buyer(req) {
  const header = (name) => req.headers?.[name]
  const ip = code(header('x-vercel-ip-country'))
  const chosen = code(req.query?.country)
  const places = chosen ? [ip, chosen] : [ip]
  const refusals = [
    buyRefusal(ip, header('x-vercel-ip-country-region')),
    // The chosen country carries no region: the request's own region is what decides inside Ukraine.
    ...(chosen ? [buyRefusal(chosen, chosen === 'UA' ? 'none' : null)] : []),
  ]
  const refusal = refusals.includes('blocked') ? 'blocked' : refusals.includes('unknown') ? 'unknown' : null
  const allows = (issuer) => refusal === null && places.every((c) => issuerAllowed(issuer, c))
  return { country: ip, refusal, allows, issuers: Object.keys(ISSUERS).filter(allows) }
}
