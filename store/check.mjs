// node store/check.mjs : fails when a listing asset or text breaks a dApp Store limit.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { inflateSync } from 'node:zlib'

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

// Share of pixels that differ from the corner colour, and the centre of the box around them. 8-bit RGB or RGBA, not interlaced.
function glyph(path) {
  const b = readFileSync(path)
  const w = b.readUInt32BE(16)
  const h = b.readUInt32BE(20)
  const n = b[25] === 6 ? 4 : 3
  if (b[24] !== 8 || (b[25] !== 2 && b[25] !== 6) || b[28] !== 0) return null
  const data = []
  for (let i = 8; i < b.length; i += 12 + b.readUInt32BE(i)) if (b.toString('latin1', i + 4, i + 8) === 'IDAT') data.push(b.subarray(i + 8, i + 8 + b.readUInt32BE(i)))
  const raw = inflateSync(Buffer.concat(data))
  const px = Buffer.alloc(w * h * n)
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (w * n + 1)]
    for (let x = 0; x < w * n; x++) {
      const i = y * w * n + x
      const a = x >= n ? px[i - n] : 0
      const up = y ? px[i - w * n] : 0
      const c = x >= n && y ? px[i - w * n - n] : 0
      const p = a + up - c
      const paeth = Math.abs(p - a) <= Math.abs(p - up) && Math.abs(p - a) <= Math.abs(p - c) ? a : Math.abs(p - up) <= Math.abs(p - c) ? up : c
      px[i] = raw[y * (w * n + 1) + 1 + x] + [0, a, up, (a + up) >> 1, paeth][filter]
    }
  }
  let count = 0
  let x0 = w
  let x1 = 0
  let y0 = h
  let y1 = 0
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * n
      if (Math.abs(px[i] - px[0]) + Math.abs(px[i + 1] - px[1]) + Math.abs(px[i + 2] - px[2]) <= 24) continue
      count++
      x0 = Math.min(x0, x)
      x1 = Math.max(x1, x)
      y0 = Math.min(y0, y)
      y1 = Math.max(y1, y)
    }
  return { cover: count / (w * h), offX: (x0 + x1 + 1) / 2 / w - 0.5, offY: (y0 + y1 + 1) / 2 / h - 0.5 }
}
const icon = new URL('icon.png', dir)
const g = existsSync(icon) && glyph(icon)
need(g, 'icon.png must be an 8-bit RGB PNG that can be measured')
if (g) {
  need(g.cover >= 0.3, `icon.png glyph covers ${Math.round(g.cover * 100)}% of the canvas, under 30%`)
  need(Math.abs(g.offX) <= 0.05 && Math.abs(g.offY) <= 0.05, `icon.png glyph is off centre by ${Math.round(g.offX * 100)}% across and ${Math.round(g.offY * 100)}% down`)
}

const listing = readFileSync(new URL('listing.md', dir), 'utf8')
const field = (title) => listing.split(`## ${title}\n`)[1]?.split('\n## ')[0].trim() ?? ''
for (const [title, max] of [['App name', 25], ['Short description', 50]]) {
  const v = field(title)
  need(v && v.length <= max, `${title} must be 1 to ${max} characters, got ${v.length}`)
}
for (const title of ['Category', 'Long description', "What's new", 'Portal fields the owner fills']) need(field(title), `${title} is missing`)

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
