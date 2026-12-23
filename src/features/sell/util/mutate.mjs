// Proves the sell tests can fail. Each mutation breaks one source line in memory (see mutation.mjs), runs the tests and requires the named ones to go red.
// Nothing on disk is touched. Run: node src/features/sell/util/mutate.mjs
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const FILES = ['sell-math', 'sell-gate'].map((f) => path.join(here, f + '.test.mjs'))

const M = 'sell-math.ts'
const G = 'sell-gate.ts'
const MUTATIONS = [
  { name: 'All goes through a Number', file: M, from: 'percent === 100 ? balance :', to: 'percent === 100 ? BigInt(Number(balance)) :', red: ['All is the exact raw balance'] },
  { name: 'percent rounds up', file: M, from: '(balance * BigInt(percent)) / 100n', to: '(balance * BigInt(percent) + 99n) / 100n', red: ['percent sells whole raw units'] },
  { name: 'dollar target rounds down', file: M, from: '(targetMicros * sample.inRaw + sample.outMicros - 1n) / sample.outMicros', to: '(targetMicros * sample.inRaw) / sample.outMicros', red: ['dollar target rounds up'] },
  { name: 'warning starts at 2 percent exactly', file: M, from: "return pct > LOSS_WARN_PCT ? 'warn' : 'ok'", to: "return pct >= LOSS_WARN_PCT ? 'warn' : 'ok'", red: ['the warning starts above 2 percent'] },
  { name: 'strong warning starts at 5 percent exactly', file: M, from: "if (pct > GAP_STRONG_PCT) return 'strong'", to: "if (pct >= GAP_STRONG_PCT) return 'strong'", red: ['the warning starts above 2 percent'] },
  { name: 'no reference reads as ok', file: M, from: "if (pct === null) return 'unknown'", to: "if (pct === null) return 'ok'", red: ['no reference is reported as unknown'] },
  { name: 'loss sign is flipped', file: M, from: 'return ((worth - Number(outMicros) / 1e6) / worth) * 100', to: 'return ((Number(outMicros) / 1e6 - worth) / worth) * 100', red: ['loss is measured'] },
  { name: 'malformed multiplier falls back to 1', file: M, from: 'return { decimals, multiplier: null }', to: 'return { decimals, multiplier: 1 }', red: ['a malformed multiplier is null'] },
  { name: 'new multiplier one second early', file: M, from: 'nowSec >= at ? next : current', to: 'nowSec > at ? next : current', red: ['the multiplier in force'] },
  { name: 'any 400 reads as no route', file: M, from: "return status >= 500 || status === 0 ? 'unavailable' : 'refused'", to: "return status >= 500 || status === 0 ? 'unavailable' : 'no-route'", red: ['only Jupiter saying there is no route'] },
  { name: 'approval window rounds up', file: M, from: 'Math.floor(blocksLeft * MIN_BLOCK_SECONDS)', to: 'Math.ceil(blocksLeft * MIN_BLOCK_SECONDS)', red: ['the approval window'] },
  { name: 'confirmed sale counts as pending', file: M, from: "(l.status === 'signed' || l.status === 'sent')", to: "(l.status === 'signed' || l.status === 'sent' || l.status === 'confirmed')", red: ['a sale in flight'] },
  { name: 'wallet asked before the re-check', file: G, from: 'await steps.recheck(fresh)\n  return steps.sign(fresh)', to: 'void steps.recheck(fresh)\n  return steps.sign(fresh)', red: ['the wallet is never asked when recheck refuses'] },
  { name: 'first sale signed instead of the fresh one', file: G, from: 'return steps.sign(fresh)', to: 'return steps.sign(proven)', red: ['the fresh sale, not the first one'] },
  { name: 'fresh blockhash step skipped', file: G, from: 'const fresh = await steps.freshen(proven)', to: 'const fresh = proven', red: ['signed only after the check', 'the wallet is never asked when freshen refuses'] },
]

let bad = 0
for (const m of MUTATIONS) {
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...FILES], {
    env: { ...process.env, SELL_MUTATION: JSON.stringify(m) },
    encoding: 'utf8',
  })
  const out = r.stdout + r.stderr
  const failed = [...out.matchAll(/^\s*not ok \d+ - (.*)$/gm)].map((x) => x[1])
  const miss = m.red.filter((n) => !failed.some((f) => f.includes(n)))
  const noMatch = out.includes('MUTATION-NO-MATCH')
  const ok = !noMatch && r.status !== 0 && miss.length === 0
  if (!ok) bad++
  console.log((ok ? 'RED ' : 'NOT RED ') + m.name + (ok ? '' : noMatch ? ' (mutation matched nothing)' : ' missing: ' + miss.join(' | ')))
}
console.log(bad ? bad + ' mutation(s) not caught' : 'all ' + MUTATIONS.length + ' mutations caught')
process.exit(bad ? 1 : 0)
