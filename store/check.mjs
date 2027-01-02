// node store/check.mjs : fails when a listing asset or text breaks a dApp Store limit.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'

const dir = new URL('.', import.meta.url)
const problems = []
const need = (ok, msg) => ok || problems.push(msg)

function png(path) {
  const b = readFileSync(path)
  if (b.toString('latin1', 1, 4) !== 'PNG') return null
  const alpha = b[25] === 4 || b[25] === 6 || b.includes('tRNS')
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), alpha }
}

function jpeg(path) {
  const b = readFileSync(path)
  for (let i = 2; i < b.length - 9; ) {
    const marker = b[i + 1]
    if (marker >= 0xc0 && marker <= 0xc3) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) }
    i += 2 + b.readUInt16BE(i + 2)
  }
  return null
}

for (const [name, w, h] of [['icon.png', 512, 512], ['banner.png', 1200, 600]]) {
  const path = new URL(name, dir)
  const s = existsSync(path) && png(path)
  need(s && s.w === w && s.h === h, `${name} must be a ${w}x${h} PNG, got ${s ? `${s.w}x${s.h}` : 'nothing'}`)
  if (s && name === 'icon.png') need(!s.alpha, 'icon.png must have no transparency')
}

const listing = readFileSync(new URL('listing.md', dir), 'utf8')
const field = (title) => listing.split(`## ${title}\n`)[1]?.split('\n## ')[0].trim() ?? ''
for (const [title, max] of [['App name', 25], ['Short description', 50]]) {
  const v = field(title)
  need(v && v.length <= max, `${title} must be 1 to ${max} characters, got ${v.length}`)
}
for (const title of ['Category', 'Long description', "What's new"]) need(field(title), `${title} is missing`)

const shotsDir = new URL('screenshots/', dir)
const shots = existsSync(shotsDir) ? readdirSync(shotsDir).filter((f) => /\.(png|jpe?g)$/i.test(f)).sort() : []
need(shots.length >= 4 && shots.length <= 8, `store/screenshots needs 4 to 8 images, has ${shots.length}`)
let first
for (const f of shots) {
  const path = new URL(f, shotsDir)
  const s = /png$/i.test(f) ? png(path) : jpeg(path)
  if (!s) {
    problems.push(`${f} is not a readable image`)
    continue
  }
  first ??= s
  need(statSync(path).size <= 3 * 1024 * 1024, `${f} is over 3 MB`)
  need(Math.min(s.w, s.h) >= 1080, `${f} is ${s.w}x${s.h}, under 1080 pixels on a side`)
  need(s.w === first.w && s.h === first.h, `${f} differs in size from the first screenshot`)
}
if (first) need(Math.abs(first.w / first.h - 9 / 16) < 0.01 || Math.abs(first.w / first.h - 16 / 9) < 0.01, `first screenshot must be 9:16 or 16:9, is ${first.w}x${first.h}`)

for (const p of problems) console.log(`FAIL ${p}`)
console.log(problems.length ? `${problems.length} problem(s)` : 'ok: listing assets and text are within limits')
process.exit(problems.length ? 1 : 0)
