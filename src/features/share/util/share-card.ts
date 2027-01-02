// The card and the words that leave the phone. Both are built from company names alone: no amount, balance, product or wallet address is ever passed in.
export type ShareKind = 'scan' | 'basket'

export interface ShareCompany {
  id: string
  name: string
}

export const CARD_WIDTH = 360
export const CARD_HEIGHT = 450
const MAX_ROWS = 5

const unique = (companies: readonly ShareCompany[]) => [...new Map(companies.map((c) => [c.id, c])).values()].slice(0, MAX_ROWS)

const list = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`)

export const shareUrl = (base: string, companies: readonly ShareCompany[]) => `${base}/s?b=${unique(companies).map((c) => encodeURIComponent(c.id)).join(',')}`

export function shareMessage(kind: ShareKind, companies: readonly ShareCompany[], url: string) {
  const names = list(unique(companies).map((c) => c.name))
  return kind === 'basket'
    ? `My Friday basket: ${names}. A little of what I already pay for, held in my own wallet. ${url}`
    : `I scanned a ${names} product. There is a tokenized stock for that company. ${url}`
}

// The card's SVG reader keeps entities as typed, so the two characters that would open a tag are dropped instead of escaped.
const text = (s: string) => {
  const clean = s.replace(/[<>]/g, '')
  return clean.length > 20 ? clean.slice(0, 19) + '…' : clean
}

const teeth = (from: number, to: number, y: number, dy: number) => {
  let d = ''
  const step = from < to ? 12 : -12
  for (let x = from; x !== to; x += step) d += ` L${x + step / 2} ${y + dy} L${x + step} ${y}`
  return d
}

// A till receipt on the icon's mustard. Where the prices would be there is a marker stroke: what was spent stays with the person sharing.
export function shareCardSvg(kind: ShareKind, companies: readonly ShareCompany[]) {
  const rows = unique(companies)
  const ink = '#1C1A16'
  const mute = '#6F6859'
  const red = '#D9341F'
  const mono = 'font-family="monospace" fill="' + ink + '"'
  const [first, second] = kind === 'basket' ? ['My Friday basket.', 'Things I pay for.'] : ['I scanned it.', 'It has a stock.']
  const lines = rows.map((c, i) => {
    const y = 198 + ((MAX_ROWS - rows.length) * 30) / 2 + i * 30
    const name = text(c.name)
    const dots = 52 + name.length * 9.2
    return (
      `<text x="48" y="${y}" font-size="15" font-weight="bold" ${mono}>${name}</text>` +
      (dots < 248 ? `<line x1="${dots}" y1="${y - 3}" x2="248" y2="${y - 3}" stroke="#CFC6B1" stroke-width="2" stroke-dasharray="2 4"/>` : '') +
      `<path d="M258 ${y - 11} L311 ${y - 13} L312 ${y} L256 ${y + 1} Z" fill="${ink}"/>`
    )
  })
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" viewBox="0 0 ${CARD_WIDTH} ${CARD_HEIGHT}">` +
    `<rect x="0" y="0" width="${CARD_WIDTH}" height="${CARD_HEIGHT}" fill="#F2B91B"/>` +
    `<path d="M24 24${teeth(24, 336, 24, 6)} L336 384${teeth(336, 24, 384, -6)} Z" fill="#F6F1E6"/>` +
    `<text x="180" y="60" font-size="13" letter-spacing="5" text-anchor="middle" font-weight="bold" ${mono}>STOCKPILE</text>` +
    `<line x1="48" y1="76" x2="312" y2="76" stroke="#CFC6B1" stroke-width="1.5" stroke-dasharray="5 4"/>` +
    `<text x="48" y="116" font-size="27" font-weight="bold" font-family="serif" fill="${ink}">${first}</text>` +
    `<text x="48" y="148" font-size="27" font-weight="bold" font-family="serif" fill="${ink}">${second}</text>` +
    lines.join('') +
    `<g transform="rotate(-7 248 352)"><rect x="196" y="336" width="104" height="30" rx="4" fill="none" stroke="${red}" stroke-width="3"/>` +
    `<text x="248" y="357" font-size="15" letter-spacing="2" text-anchor="middle" font-weight="bold" font-family="monospace" fill="${red}">${kind === 'basket' ? 'MINE' : 'SCANNED'}</text></g>` +
    `<text x="48" y="356" font-size="10" font-family="monospace" fill="${mute}">prices kept private</text>` +
    `<text x="180" y="416" font-size="17" font-weight="bold" font-family="serif" text-anchor="middle" fill="${ink}">Own a little of what you spend on.</text>` +
    `<text x="180" y="436" font-size="10" font-family="monospace" text-anchor="middle" fill="${ink}">Tokenized stocks. Not shareholder rights.</text>` +
    `</svg>`
  )
}
