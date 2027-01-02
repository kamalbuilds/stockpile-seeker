// Property: whatever the app hears, from any route, in any order, buying is allowed only when the latest clear answer of
// /api/country for the chosen country was a 200 and no refusal has been heard since. With no country it is never allowed. Bodies are the live server's own
// (gate-shapes.json, read 2027-01-02 from a blocked and an allowed connection, arrays cut to two items).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'

import { setup, SRC } from './harness.mjs'

const S = JSON.parse(fs.readFileSync(new URL('./gate-shapes.json', import.meta.url), 'utf8'))
const load = (ctx, rel) => import(pathToFileURL(path.join(SRC, rel)).href + '?gen=' + ctx.app.gen)

const UNREAD = { error: 'Your country could not be read' }
const ok = (body) => [200, body]
const COMMON = { down: 'throw', error: [500, { error: 'down' }], refused: [451, S['basket-in']], unread: [503, UNREAD] }
// Each route with the answers it can give, and how the app calls it.
const ROUTES = {
  country: { call: (m, c) => m.buy.askCountry(c || null), answers: { ...COMMON, refused: [451, S['country-in']], yes: ok(S['country-de']), noIssuers: ok({ country: 'DE' }) } },
  asset: { call: (m, c) => m.api.asset('nvidia', c || null), answers: { down: 'throw', error: COMMON.error, fromAllowed: ok(S['asset-de']), fromBlocked: ok(S['asset-in']) } },
  basket: { call: (m, c) => m.api.basket(['netflix'], [5_000_000], undefined, c || null), answers: { ...COMMON, priced: ok(S['basket-de']) } },
  wallet: { call: (m) => m.api.wallet('So11111111111111111111111111111111111111112', []), answers: { ...COMMON, data: ok(S.wallet) } },
  mints: { call: (m) => m.api.mints(), answers: { ...COMMON, data: ok(S.mints) } },
  prices: { call: (m) => m.api.prices(['nvidia']), answers: { ...COMMON, data: ok(S.prices) } },
  lookup: { call: (m) => m.api.lookup('5449000000996'), answers: { ...COMMON, data: ok(S.lookup) } },
  search: { call: (m) => m.api.search('coca'), answers: { ...COMMON, data: ok(S.search) } },
  catalog: { call: (m) => m.api.catalog(), answers: { ...COMMON, data: ok(S.catalog) } },
  discover: { call: (m) => m.api.discover(), answers: { ...COMMON, data: ok(S.discover) } },
  insights: { call: (m) => m.api.insights('nvidia', 'Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh', null, null), answers: { ...COMMON, data: ok(S.insights) } },
}
const COUNTRIES = ['AE', 'DE', '']

// What an oracle that only trusts the country question would say. allowed holds the countries with a standing yes.
function model(events) {
  const allowed = new Set()
  for (const e of events) {
    const refusal = e.answer === 'refused' || e.answer === 'unread' || (e.route === 'asset' && e.answer === 'fromBlocked')
    if (refusal) allowed.clear()
    else if (e.route === 'country' && e.answer === 'yes') allowed.add(e.country)
  }
  return allowed
}

async function run(modules, events) {
  const { $answers, gateOf } = modules.gate
  $answers.set({})
  for (const [i, e] of events.entries()) {
    const answer = ROUTES[e.route].answers[e.answer]
    globalThis.fetch = async () => {
      if (answer === 'throw') throw new TypeError('Network request failed')
      return new Response(JSON.stringify(answer[1]), { status: answer[0] })
    }
    await ROUTES[e.route].call(modules, e.country).catch(() => undefined)
    const want = model(events.slice(0, i + 1))
    for (const c of COUNTRIES) {
      const got = gateOf(modules.basket.buyBlock(c || null), $answers.get()[c]).state === 'allowed'
      const yes = c !== '' && want.has(c)
      if (got !== yes) return `after step ${i + 1}, country '${c}': app says ${got ? 'allowed' : 'not allowed'}, the rule says ${yes ? 'allowed' : 'not allowed'}`
    }
  }
  return null
}

// A small seeded generator, so a failure repeats.
const seeded = (seed) => () => (seed = (seed * 48271) % 2147483647) / 2147483647
const pick = (rand, list) => list[Math.floor(rand() * list.length)]
function sequence(rand) {
  return Array.from({ length: 1 + Math.floor(rand() * 10) }, () => {
    // Half the steps are the country question, so a yes is often standing when something else arrives.
    const route = rand() < 0.5 ? 'country' : pick(rand, Object.keys(ROUTES))
    return { answer: pick(rand, Object.keys(ROUTES[route].answers)), country: pick(rand, COUNTRIES), route }
  })
}

// Drops steps while the sequence still fails, so the report shows the shortest story.
async function shrink(modules, events) {
  for (let i = 0; i < events.length; i++) {
    const shorter = events.filter((_, k) => k !== i)
    if (shorter.length && (await run(modules, shorter))) return shrink(modules, shorter)
  }
  return events
}

async function app() {
  const ctx = await setup()
  return {
    api: (await load(ctx, 'features/shelf/data-access/shelf-api.ts')).shelfApi,
    buy: await load(ctx, 'features/shelf/util/buy.ts'),
    gate: await load(ctx, 'features/basket/util/buy-gate.ts'),
    basket: await load(ctx, 'features/basket/util/basket.ts'),
  }
}

// The three stories the reviewers ran against the live server.
for (const [name, events] of [
  ['a stock page on a blocked connection does not turn a refusal into a yes', [['country', 'AE', 'refused'], ['asset', 'AE', 'fromAllowed']]],
  ['a stock page never allows buying by itself', [['asset', 'AE', 'fromBlocked']]],
  ['a refusal is not forgotten when the country setting changes back', [['country', 'AE', 'yes'], ['country', 'DE', 'refused'], ['country', 'AE', 'down']]],
]) {
  test(name, async () => {
    const modules = await app()
    const real = globalThis.fetch
    try {
      assert.equal(await run(modules, events.map(([route, country, answer]) => ({ answer, country, route }))), null)
    } finally {
      globalThis.fetch = real
    }
  })
}

test('property: only the country question can allow buying, over random answers from every route', async () => {
  const modules = await app()
  const real = globalThis.fetch
  const rand = seeded(20270102)
  const seen = new Set()
  try {
    for (let n = 0; n < 1500; n++) {
      const events = sequence(rand)
      for (const e of events) seen.add(e.route + ':' + e.answer)
      if (await run(modules, events)) {
        const short = await shrink(modules, events)
        assert.fail(`${await run(modules, short)}\n${short.map((e) => `  ${e.route}(${e.country || 'none'}) ${e.answer}`).join('\n')}`)
      }
    }
  } finally {
    globalThis.fetch = real
  }
  // Every answer of every route was tried.
  assert.equal(seen.size, Object.values(ROUTES).reduce((s, r) => s + Object.keys(r.answers).length, 0))
})

// The screens' one hook must hand the phone's rule the country as it is, none included.
test('with no country chosen the screens are not allowed, and say to choose one', async () => {
  const ctx = await setup()
  const { gateOf } = await load(ctx, 'features/basket/util/buy-gate.ts')
  const { buyBlock } = await load(ctx, 'features/basket/util/basket.ts')
  assert.deepEqual(gateOf(buyBlock(null), { state: 'allowed' }), { reason: 'Choose your country before you buy.', state: 'refused' })
  const hook = fs.readFileSync(path.join(SRC, 'features/basket/ui/use-buy-gate.ts'), 'utf8')
  assert.match(hook, /gateOf\(buyBlock\(country\), answers\[country \?\? ''\]\)/)
})
