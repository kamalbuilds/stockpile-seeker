import './mutation.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

// Loaded after mutation.mjs has run, so a mutation applies to it.
const { signOnlyProven } = await import('./sell-gate.ts')

function run(fail) {
  const log = []
  const step = (name, out) => async (...a) => {
    log.push(name)
    if (fail === name) throw new Error(name + ' refused')
    return out ?? a[0]
  }
  const done = signOnlyProven({
    check: step('check', 'proven'),
    freshen: step('freshen'),
    recheck: step('recheck'),
    sign: step('sign', 'signed'),
  })
  return { log, done }
}

test('a sale is signed only after the check, the fresh blockhash and the re-check, in that order', async () => {
  const { log, done } = run(null)
  assert.equal(await done, 'signed')
  assert.deepEqual(log, ['check', 'freshen', 'recheck', 'sign'])
})

for (const failing of ['check', 'freshen', 'recheck']) {
  test(`the wallet is never asked when ${failing} refuses`, async () => {
    const { log, done } = run(failing)
    await assert.rejects(done, new RegExp(failing + ' refused'))
    assert.ok(!log.includes('sign'))
  })
}

test('the fresh sale, not the first one, is what is re-checked and signed', async () => {
  const seen = []
  await signOnlyProven({
    check: async () => 'first',
    freshen: async (p) => p + '+fresh',
    recheck: async (f) => void seen.push(['recheck', f]),
    sign: async (f) => void seen.push(['sign', f]),
  })
  assert.deepEqual(seen, [['recheck', 'first+fresh'], ['sign', 'first+fresh']])
})
