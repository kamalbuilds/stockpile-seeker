import { catalog } from '../lib/match.js'
import country from './country.js'

// The page a shared link shows when the app is not installed. Only company names from our own catalog are ever printed, so the link cannot put words on it.
const APK = 'https://github.com/kamalbuilds/stockpile-seeker/releases/latest'
const SUFFIX = /\s*(\(class [a-z]\)|class [a-z]|plc|s\.a\.|sa|inc\.?|corp\.?|corporation)\s*$/i
const PEOPLE_SAY = { 'alphabet-class-a': 'Google', amd: 'AMD', 'meta-platforms': 'Meta', sp500: 'S&P 500 index' }

const escape = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function nameOf(id) {
  if (Object.hasOwn(PEOPLE_SAY, id)) return PEOPLE_SAY[id]
  if (!Object.hasOwn(catalog, id)) return null
  return catalog[id].name.replace(SUFFIX, '') || catalog[id].name
}

export function sharePage(ids, blocked) {
  const names = [...new Set(ids)].map(nameOf).filter(Boolean).slice(0, 5)
  const rows = names.map((n) => `<li><b>${escape(n)}</b><i></i><s aria-label="price kept private"></s></li>`).join('')
  const action = blocked
    ? '<p class="note">Stockpile is not offered in your country.</p>'
    : `<a class="button" href="${APK}">Download the Android app</a>
<p class="note">Not offered in the United States or its territories, the United Kingdom, Canada, Australia, India or other restricted countries.</p>`
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Stockpile: own a little of what you spend on</title>
<meta name="description" content="An Android app for Solana Seeker that turns weekly spending into a small basket of tokenized stocks, approved in your own wallet.">
<style>
body{margin:0;background:#F2B91B;color:#1C1A16;font:16px/1.5 ui-monospace,Menlo,monospace}
main{max-width:24rem;margin:0 auto;padding:2rem 1rem}
.slip{background:#F6F1E6;padding:1.75rem 1.25rem 2rem;clip-path:polygon(0 0,100% 0,100% 100%,95% calc(100% - 6px),90% 100%,85% calc(100% - 6px),80% 100%,75% calc(100% - 6px),70% 100%,65% calc(100% - 6px),60% 100%,55% calc(100% - 6px),50% 100%,45% calc(100% - 6px),40% 100%,35% calc(100% - 6px),30% 100%,25% calc(100% - 6px),20% 100%,15% calc(100% - 6px),10% 100%,5% calc(100% - 6px),0 100%)}
.brand{margin:0;text-align:center;letter-spacing:.4em;font-weight:700}
h1{font:700 1.9rem/1.15 Georgia,serif;margin:1.25rem 0}
ul{list-style:none;margin:0 0 1.25rem;padding:0}
li{display:flex;align-items:baseline;gap:.5rem;padding:.25rem 0}
li i{flex:1;border-bottom:2px dotted #CFC6B1}
li s{width:3.25rem;height:.8rem;background:#1C1A16;transform:rotate(-2deg)}
.button{display:block;margin:1.5rem 0 .75rem;padding:1rem;border-radius:12px;background:#1C1A16;color:#F6F1E6;text-align:center;text-decoration:none;font-weight:700}
.note{font-size:.8rem;color:#6F6859;margin:.75rem 0 0}
</style>
</head>
<body>
<main>
<div class="slip">
<p class="brand">STOCKPILE</p>
<h1>Own a little of what you spend on</h1>
${rows ? `<ul>${rows}</ul>` : ''}
<p>Stockpile notes what you spend and offers a small basket of tokenized stocks in those companies each Friday. You approve it in your own wallet.</p>
${action}
<p class="note">A tokenized stock follows a share price. It carries no shareholder rights and its value can fall.</p>
</div>
</main>
</body>
</html>`
}

// The same answer the app gets before a buy, from the same route, so the page can never offer what the app refuses.
async function offered(req) {
  let status = 0
  const res = { setHeader() {}, status: (s) => ((status = s), res), json: () => res }
  await country({ headers: req.headers ?? {}, query: {} }, res)
  return status === 200
}

export default async function handler(req, res) {
  const blocked = !(await offered(req))
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  // The page differs by country, so no shared cache may keep it.
  res.setHeader('Cache-Control', 'no-store')
  res.status(200).send(sharePage(String(req.query?.b ?? '').split(',').slice(0, 10), blocked))
}
