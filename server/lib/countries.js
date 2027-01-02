// Who may buy what, in one place: the server and the app both import this file.
// Countries are ISO 3166-1 alpha-2. Only buying reads these rules: holdings can always be viewed and sold.

const BACKED = 'https://assets.backed.fi/legal-documentation/restricted-countries'
const ONDO = 'https://docs.ondo.finance/ondo-stocks/eligibility'

const list = (source, read, codes) => ({ source, read, codes: codes.split(' ') })

export const LISTS = {
  // Stockpile's own choice, on top of the issuers' lists. PR GU VI AS MP UM are US territories, CX CC NF HM Australian ones.
  // UK Crown Dependencies and Overseas Territories are left open on purpose, pending legal advice.
  stockpile: list('Stockpile product decision', '2027-01-02', 'US GB CA AU IN PR GU VI AS MP UM CX CC NF HM'),
  // xStocks: "Prohibited Countries" on the Backed page.
  backedProhibited: list(BACKED, '2027-01-02', 'IR KP SY US'),
  // xStocks: "Non-Serviceable Countries" on the Backed page. Its "Occupied regions of Ukraine" are UKRAINE below.
  backedNotServiced: list(BACKED, '2027-01-02', 'AF BY CF CD CU ET HT IQ LB LY ML MZ MM NI NG PH RU SO SS SD VE YE ZW'),
  // xStocks: Base Prospectus of Backed Assets (JE) Limited dated 8 May 2026, as filed on 27 July 2026, General Sales
  // Restrictions, pages 8 and 135. In Switzerland the securities "may be offered exclusively to professional
  // investors", a status the app cannot check. Its other limits are the US, the UK and sanctioned places, all above.
  // The prospectus is notified to the EEA states; that notification is not read here as cover for an offer.
  backedProspectus: list('https://assets.backed.fi/legal-documentation', '2027-01-02', 'CH'),
  // Ondo: "Jurisdiction-Based Prohibitions". Its Ukraine regions are UKRAINE below.
  ondoProhibited: list(ONDO, '2027-01-02', 'AF BY CA CU KP IR LY MM RU SO SS SD SY US PR GU VI AS MP UM VE'),
  // Ondo: "Jurisdiction-Based Restrictions". Ondo tokens are not offered in these countries:
  // Brazil, the European Economic Area (with the codes of its overseas parts), Hong Kong, Malaysia, Singapore,
  // Switzerland and the United Kingdom.
  ondoLimited: list(
    ONDO,
    '2027-01-02',
    'BR HK MY SG CH GB AT BE BG HR CY CZ DK EE FI FR DE GR HU IS IE IT LV LI LT LU MT NL NO PL PT RO SK SI ES SE AX GF GP MQ RE YT MF SJ',
  ),
}

// Both issuers bar occupied parts of Ukraine. Ondo names them, and Stockpile applies those names to every issuer:
// Crimea, Sevastopol, Donetsk, Luhansk, Kherson, Zaporizhzhia (ISO 3166-2:UA).
export const UKRAINE = { source: ONDO, read: '2027-01-02', regions: ['43', '40', '14', '09', '65', '23'] }

// Only these issuers can be bought, each with the lists that bar it beyond BLOCKED_COUNTRIES. Any other issuer the
// price data names is shown with its price and never bought.
export const ISSUERS = {
  xStocks: [],
  'Ondo Finance': ['ondoProhibited', 'ondoLimited'],
}

export const BLOCKED_COUNTRIES = [
  ...new Set([...LISTS.stockpile.codes, ...LISTS.backedProhibited.codes, ...LISTS.backedNotServiced.codes, ...LISTS.backedProspectus.codes]),
]

// Every ISO 3166-2:UA region. A value outside this list says nothing about where the request is.
const UA_REGIONS = '05 07 09 12 14 18 21 23 26 30 32 35 40 43 46 48 51 53 56 59 61 63 65 68 71 74 77'.split(' ')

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
  if (!UA_REGIONS.includes(r)) return 'unknown'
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
    // The chosen country carries no region: only the request's own region can clear Ukraine, and only for a request from Ukraine.
    ...(chosen ? [buyRefusal(chosen, chosen === 'UA' && ip === 'UA' ? header('x-vercel-ip-country-region') : null)] : []),
  ]
  const refusal = refusals.includes('blocked') ? 'blocked' : refusals.includes('unknown') ? 'unknown' : null
  const allows = (issuer) => refusal === null && places.every((c) => issuerAllowed(issuer, c))
  return { country: ip, refusal, allows, issuers: Object.keys(ISSUERS).filter(allows) }
}
