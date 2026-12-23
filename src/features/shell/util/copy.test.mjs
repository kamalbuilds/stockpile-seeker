import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const SRC = new URL('../../../', import.meta.url).pathname

function sources(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.(ts|tsx)$/.test(name) ? [path] : []
  })
}

const files = sources(SRC).map((path) => ({ path: path.slice(SRC.length), text: readFileSync(path, 'utf8') }))

// These are tokenized stocks and may carry no shareholder rights, so no screen may say the person owns a company or a piece of it.
const OWNERSHIP = /own a (piece|slice|share)|you own\b|you now own|\bowned\b|\bowns\b|ownership|own it\b|'OWNED'/i
// Words for developers that a person never needs to read, in a quoted string or in screen text.
const WORD = '(Mainnet|Devnet|Testnet|cluster|RPC)'
const DEVELOPER = new RegExp('(["\'`])[^"\'`\\n]*\\b' + WORD + '\\b[^"\'`\\n]*\\1|>[^<>{}\\n]*\\b' + WORD + '\\b[^<>{}\\n]*<', 'i')
const PICKER = /ClusterUiSelect|settings\/cluster/
const withoutImports = (text) => text.replace(/^import .*$/gm, '').replace(/^\s*from .*$/gm, '')

test('no screen says the person owns a company or a piece of it', () => {
  const hits = files.filter((f) => !f.path.includes('/util/verify-swap') && OWNERSHIP.test(f.text)).map((f) => f.path)
  assert.deepEqual(hits, [])
})

test('no em dash or double hyphen sentence break in any source line', () => {
  const hits = files.filter((f) => /\u{2014}| -- /u.test(f.text)).map((f) => f.path)
  assert.deepEqual(hits, [])
})

test('the settings and wallet screens show no developer vocabulary', () => {
  const shown = files.filter((f) => /^(app\/(settings|wallet)\/|features\/settings\/|features\/wallet\/(wallet-feature|ui\/))/.test(f.path))
  assert.ok(shown.length >= 4)
  const hits = shown.filter((f) => DEVELOPER.test(withoutImports(f.text)) || PICKER.test(f.text)).map((f) => f.path)
  assert.deepEqual(hits, [])
})
