// Proves the flow tests can fail. Each mutation breaks one source line in memory (see BASKET_MUTATION in harness.mjs), runs the flow tests
// and requires the named tests to go red. Nothing on disk is touched. Run: node src/features/basket/test/mutate.mjs [name-filter]
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const FILES = ['buy-flow', 'buy-failures', 'buy-restart', 'buy-expiry-retry', 'buy-ground-truth', 'spend-orders'].map((f) => path.join(here, f + '.test.mjs'))

const B = 'util/buy-basket.ts'
const O = 'util/order.ts'
const V = 'util/verify-swap.ts'
const MUTATIONS = [
  { name: 'buy accepts 90% of the quoted shares', file: B, from: 'const MIN_OUT_PERCENT = 98n', to: 'const MIN_OUT_PERCENT = 90n', red: ['price moved between quote and buy'] },
  { name: 'retry accepts 80% of the original shares', file: B, from: 'const RETRY_MIN_OUT_PERCENT = 95n', to: 'const RETRY_MIN_OUT_PERCENT = 80n', red: ['retry accepts a price down to 95%'] },
  { name: 'impact limit is exclusive', file: B, from: 'if (impact > MAX_IMPACT_PCT)', to: 'if (impact >= MAX_IMPACT_PCT)', red: ['price impact'] },
  { name: 'quote of exactly 120s is stale', file: B, from: 'Date.now() - quoted.at > MAX_QUOTE_AGE_MS', to: 'Date.now() - quoted.at >= MAX_QUOTE_AGE_MS', red: ['exactly 120 seconds old'] },
  { name: 'quote of 121s is fresh', file: B, from: 'Date.now() - quoted.at > MAX_QUOTE_AGE_MS', to: 'Date.now() - quoted.at > MAX_QUOTE_AGE_MS * 2', red: ['gates:'] },
  { name: 'exact USDC is refused', file: B, from: 'if (have.usdcMicros < micros)', to: 'if (have.usdcMicros <= micros)', red: ['low USDC', 'retry needs USDC only'] },
  { name: 'short USDC is allowed', file: B, from: 'if (have.usdcMicros < micros)', to: 'if (have.usdcMicros < micros - 1)', red: ['low USDC', 'retry needs USDC only'] },
  { name: 'exact SOL is refused', file: B, from: 'if (have.lamports < lamports)', to: 'if (have.lamports <= lamports)', red: ['low SOL', 'retry needs SOL only'] },
  { name: 'a changed transaction is accepted', file: B, from: 'if (!sameBytes(signed[i].messageBytes, txs[i].messageBytes))', to: 'if (false)', red: ['altered transaction'] },
  { name: 'every approval carries one transaction', file: B, from: 'const groups = chunks(built, support.maxPerRequest)', to: 'const groups = chunks(built, 1)', red: ['max'] },
  { name: 'missing max counts as ten', file: B, from: 'Number.isInteger(max) && max > 0 ? max : 1', to: 'Number.isInteger(max) && max > 0 ? max : 10', red: ['max'] },
  { name: 'sign-and-send is never used', file: B, from: "? 'signAndSend'\n        : 'none'", to: "? 'none'\n        : 'none'", red: ['sign-and-send'] },
  { name: 'a failing simulation is signed anyway', file: B, from: 'if (sim.value.err) throw new LegRefused(', to: 'if (false) throw new LegRefused(', red: ['failing simulation'] },
  { name: 'buy does not check that nothing was bought', file: B, from: '    assertNothingBought(week)\n    const support', to: '    const support', red: ['same quote cannot be bought twice'] },
  { name: 'legs are sent before they are saved', file: B, from: '(legs) => void startOrder(orderStore, { ...order, legs }),', to: '(legs) => {\n        for (const l of legs) void chain.send(l.tx)\n        void startOrder(orderStore, { ...order, legs })\n      },', red: ['signed legs on disk before any send'] },
  { name: 'a verifier amount check is skipped', file: 'util/verify-swap.ts', from: 'if (r.inAmount !== inAmount) bad(', to: 'if (false) bad(', red: ['verifier refuses at quote time'] },
  { name: 'ground truth: debit not checked', file: V, from: 'if (!solIn && (delta.get(g.inMint) ?? 0n) !== -g.inAmount) bad(', to: 'if (false) bad(', red: ['showing wrongDebit'] },
  { name: 'ground truth: any credit is enough', file: V, from: 'if (received <= 0n || received < g.minOut) bad(', to: 'if (received <= 0n) bad(', red: ['showing lowCredit', 'showing creditMinMinus1'] },
  { name: 'ground truth: exactly the minimum is refused', file: V, from: 'received < g.minOut) bad(', to: 'received <= g.minOut) bad(', red: ['exactly the minimum shown is received'] },
  { name: 'ground truth: other tokens may fall', file: V, from: 'if (mint !== g.inMint && mint !== g.outMint && d < 0n)', to: 'if (false)', red: ['showing otherTokenDrop'] },
  { name: 'ground truth: SOL is not bounded', file: V, from: 'if (spent > allowed) bad(', to: 'if (false) bad(', red: ['showing solDrain'] },
  { name: 'ground truth: one lamport over is allowed', file: V, from: 'if (spent > allowed) bad(', to: 'if (spent > allowed + 1n) bad(', red: ['showing solDrainOne'] },
  { name: 'ground truth: delegate and state changes pass', file: V, from: '!sameBytes(a, b, 72, 109) ||', to: '', red: ['showing newDelegate', 'already had is refused'] },
  { name: 'ground truth: closing an account passes', file: V, from: "if (!qt && mint !== WSOL) bad(", to: 'if (false) bad(', red: ['showing closed'] },
  { name: 'ground truth: new account may have a close authority', file: V, from: '!allZero(q!.data, 129, 133) ||', to: '', red: ['showing closeAuthority'] },
  { name: 'ground truth: a missing account passes', file: V, from: 'if (p === undefined || q === undefined) bad(', to: 'if (false) bad(', red: ['showing shortAccounts'] },
  { name: 'ground truth: an unreadable fee passes', file: V, from: "if (g.fee === null) bad(", to: 'if (false) bad(', red: ['fee that cannot be read'] },
  { name: 'a foreign signer is accepted', file: 'util/verify-swap.ts', from: "if (signers.length !== 1 || signers[0] !== x.owner) bad(", to: "if (false) bad(", red: ['verifier refuses'] },
  { name: 'an unreadable network fee is signed anyway', file: B, from: 'if (fee.value === null) throw new LegRefused(', to: 'if (false) throw new LegRefused(', red: ['network fee the node cannot report'] },
  { name: 'one miss expires a leg', file: O, from: 'export const EXPIRY_MISSES = 2', to: 'export const EXPIRY_MISSES = 1', red: ['one look past the limit'] },
  { name: 'a processed signature counts as confirmed', file: O, from: "if (st.confirmation === 'confirmed' || st.confirmation === 'finalized')", to: 'if (true)', red: ['part of the basket confirmed'] },
  { name: 'a chain error is ignored', file: O, from: 'if (st.err != null)', to: 'if (false)', red: ['mixed results'] },
  {
    name: 'a pending leg can be retried (all three guards removed)',
    file: O,
    edits: [
      { from: "l.status === 'failed' || l.status === 'expired'", to: "l.status === 'failed' || l.status === 'expired' || l.status === 'sent'" },
      { from: 'canRetry(l) && !locked.has(l.assetId)', to: 'canRetry(l)' },
      { from: 'if (!canRetry(old) || locked.has(f.assetId))', to: 'if (!canRetry(old))' },
    ],
    red: ['still waiting inside its window'],
  },
  { name: 'history is not searched', file: 'data-access/basket-orders.ts', from: 'searchTransactionHistory: true', to: 'searchTransactionHistory: false', red: ['lands late', 'chain.observe'] },
  { name: 'preflight is processed', file: 'data-access/basket-orders.ts', from: "preflightCommitment: 'confirmed'", to: "preflightCommitment: 'processed'", red: ['chain.send'] },
  { name: 'settleOrder starts a loop per call', file: 'data-access/basket-orders.ts', from: 'if (live) return live as Promise<Order | undefined>', to: '', red: ['share one loop'] },
  { name: 'budget lower bound is open', file: 'data-access/spend-store.ts', from: 'budgetMicros < MIN_BUDGET_MICROS', to: 'budgetMicros <= MIN_BUDGET_MICROS', red: ['weekly budget'] },
  { name: 'country is not upper-cased', file: 'data-access/spend-store.ts', from: 'code.trim().toUpperCase()', to: 'code.trim()', red: ['country is two letters', 'every change is on disk'] },
]

function run(mutation) {
  const env = { ...globalThis.process.env }
  if (mutation) env.BASKET_MUTATION = JSON.stringify(mutation)
  const r = spawnSync('node', ['--test', '--test-timeout=30000', '--test-reporter=tap', ...FILES], { env, encoding: 'utf8', maxBuffer: 1 << 26 })
  const out = r.stdout + r.stderr
  const red = new Set([...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1].replace(/ # .*$/, '')))
  return { red, out }
}

const filter = globalThis.process.argv[2]
const base = run(null)
console.log('baseline: ' + base.red.size + ' red (known bugs and gaps)')
let bad = 0
for (const m of MUTATIONS.filter((x) => !filter || x.name.includes(filter))) {
  const { red, out } = run(m)
  if (/MUTATION-NO-MATCH/.test(out) || !out.includes('MUTATION-APPLIED')) {
    console.log('NOT APPLIED  ' + m.name)
    bad++
    continue
  }
  const fresh = [...red].filter((n) => !base.red.has(n))
  const missed = m.red.filter((needle) => !fresh.some((n) => n.includes(needle)))
  if (missed.length) bad++
  console.log((missed.length ? 'SURVIVED    ' : 'killed      ') + m.name + '  -> ' + fresh.length + ' new red' + (missed.length ? '  expected but green: ' + missed.join(' | ') : ''))
}
globalThis.process.exitCode = bad ? 1 : 0
