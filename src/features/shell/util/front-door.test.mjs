import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const SRC = fileURLToPath(new URL('../../../', import.meta.url))
const APP = path.join(SRC, 'app')

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]))
}

// expo-router file rules: (group) folders add no url segment, index adds none, _layout is not a route.
const routes = walk(APP)
  .filter((f) => /\.tsx$/.test(f) && !path.basename(f).startsWith('_layout'))
  .map((file) => {
    const segs = path
      .relative(APP, file)
      .replace(/\.tsx$/, '')
      .split(path.sep)
      .filter((s) => !/^\(.*\)$/.test(s))
    if (segs.at(-1) === 'index') segs.pop()
    return { file, route: '/' + segs.join('/') }
  })

const layout = fs.readFileSync(path.join(APP, '_layout.tsx'), 'utf8')

test('only one file answers the root url, and it sends people to the basket', () => {
  const root = routes.filter((r) => r.route === '/')
  assert.equal(root.length, 1, 'root url files: ' + root.map((r) => r.file).join(', '))
  assert.match(fs.readFileSync(root[0].file, 'utf8'), /<Redirect href="\/basket"/)
})

test('basket is the first tab and every declared tab has a screen', () => {
  const names = [...layout.matchAll(/Tabs\.Screen[\s\S]*?name="([^"]+)"/g)].map((m) => m[1])
  assert.equal(names[0], 'basket')
  for (const n of names) {
    const hit = routes.some((r) => r.route === (n === 'index' ? '/' : '/' + n) || r.route.startsWith('/' + n + '/'))
    assert.ok(hit, 'tab "' + n + '" has no route file')
  }
})

test('tapping the Friday notification opens the basket, from cold or running', () => {
  assert.match(layout, /getLastNotificationResponse|useLastNotificationResponse/)
  assert.match(layout, /addNotificationResponseReceivedListener|useLastNotificationResponse/)
  assert.match(layout, /router\.navigate\(.*'\/basket'\)/)
  const reminder = fs.readFileSync(path.join(SRC, 'features/basket/ui/friday-reminder.ts'), 'utf8')
  assert.match(reminder, /data:\s*\{\s*url:\s*'\/basket'/)
})

test('every in-app link points at a real route', () => {
  const patterns = routes.map((r) => new RegExp('^' + r.route.replace(/\[[^\]]+\]/g, '[^/]+') + '$'))
  const links = []
  for (const f of walk(SRC).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.'))) {
    const text = fs.readFileSync(f, 'utf8')
    for (const m of text.matchAll(/pathname: '(\/[^']*)'/g)) links.push([f, m[1].replace(/\[[^\]]+\]/g, 'x')])
    for (const m of text.matchAll(/router\.(?:push|replace|navigate)\('(\/[^']*)'/g)) links.push([f, m[1]])
    for (const m of text.matchAll(/href="(\/[^"]*)"/g)) links.push([f, m[1]])
  }
  assert.ok(links.length > 8, 'found ' + links.length + ' links')
  for (const [f, url] of links) assert.ok(patterns.some((p) => p.test(url)), path.relative(SRC, f) + ' links to ' + url)
})

// Expo Router sends a focused `href: null` tab back to the first tab, so nothing may link into one.
test('no in-app link lands in a hidden tab', () => {
  const hidden = layout
    .split('<Tabs.Screen')
    .slice(1)
    .filter((block) => /href:\s*null/.test(block))
    .map((block) => block.match(/name="([^"]+)"/)[1])
  const linked = new Set()
  for (const f of walk(SRC).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.'))) {
    const text = fs.readFileSync(f, 'utf8')
    for (const m of text.matchAll(/pathname: '\/([^'/]+)|router\.(?:push|replace|navigate)\('\/([^'/]+)|href="\/([^"/]+)/g)) linked.add(m[1] ?? m[2] ?? m[3])
  }
  assert.ok(linked.has('shelf'), 'link scan found nothing')
  for (const h of hidden) assert.ok(!linked.has(h), 'a link lands in the hidden tab "' + h + '", which redirects to the basket')
})

test('typed and pasted text is kept in storage so an activity recreate cannot lose it', () => {
  const inputs = [
    'features/basket/basket-feature-statement.tsx',
    'features/basket/ui/company-picker.tsx',
    'features/basket/ui/amount-form.tsx',
    'features/basket/ui/add-spend.tsx',
    'features/basket/ui/country-picker.tsx',
    'features/shelf/shelf-feature-scan.tsx',
  ]
  for (const f of inputs) {
    const text = fs.readFileSync(path.join(SRC, f), 'utf8')
    assert.match(text, /useDraft\(/, f + ' keeps typed text in component state only')
  }
})
