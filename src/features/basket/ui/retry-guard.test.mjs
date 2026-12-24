import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'

const SRC = new URL('../../../', import.meta.url).pathname

const walk = (dir) =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? (f === 'test' || f === 'util' ? [] : walk(p)) : /\.tsx?$/.test(f) ? [p] : []
  })

// The functions of a screen that call retryLegs, as text: a function runs from its own line to the next function line.
export function retryCallers(source) {
  const starts = [...source.matchAll(/^ *(?:export )?(?:async )?function \w+\(/gm)].map((m) => m.index)
  return [...source.matchAll(/\bretryLegs\(/g)].map((m) => {
    const from = Math.max(0, ...starts.filter((i) => i < m.index))
    const to = Math.min(source.length, ...starts.filter((i) => i > m.index))
    return source.slice(from, to)
  })
}

// A quote made where the wallet is asked is a quote the person never saw.
export const madeInTheSameTap = (fn) => /\bquote(Retry|Basket)\(/.test(fn)

test('the check itself fails on a screen that quotes and retries in one function', () => {
  const bad = 'async function retry(o) {\n  const q = await quoteRetry(o, ids, wallet)\n  await retryLegs(o.id, wallet, q)\n}\nfunction other() {}\n'
  const callers = retryCallers(bad)
  assert.equal(callers.length, 1)
  assert.ok(madeInTheSameTap(callers[0]))
  const good = 'async function review(o) {\n  setLook(await quoteRetry(o, ids, wallet))\n}\nasync function retry(o, reviewed) {\n  await retryLegs(o.id, wallet, reviewed)\n}\n'
  assert.equal(retryCallers(good).length, 1)
  assert.ok(!madeInTheSameTap(retryCallers(good)[0]))
})

test('no screen calls retryLegs with a quote made in the same tap', () => {
  const callers = walk(SRC).flatMap((f) => retryCallers(readFileSync(f, 'utf8')).map((fn) => ({ f, fn })))
  assert.ok(callers.length >= 1, 'the order receipt calls retryLegs, so at least one caller is found')
  for (const { f, fn } of callers) assert.ok(!madeInTheSameTap(fn), f + ' quotes and retries in one function')
})
