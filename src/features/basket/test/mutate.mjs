// Proves the flow tests can fail. Each mutation breaks one source line in memory (see BASKET_MUTATION in harness.mjs), runs the flow tests
// and requires the named tests to go red. Nothing on disk is touched. Run: node src/features/basket/test/mutate.mjs [name-filter]
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../../..')
const FILES = [
  'src/features/basket/test/buy-*.test.mjs',
  'src/features/basket/test/attack-round3.test.mjs',
  'src/features/basket/test/attack-round4.test.mjs',
  'src/features/basket/test/attack-round5.test.mjs',
  'src/features/sell/util/*.test.mjs',
  'src/features/basket/test/ruling8-engine.test.mjs',
  'src/features/basket/test/spend-orders.test.mjs',
  'src/features/basket/test/ruling5-shelf.test.mjs',
  'src/features/basket/test/unknown-leg.test.mjs',
  'src/features/basket/test/retry-review.test.mjs',
  'src/features/basket/util/*.test.mjs',
  'src/features/shell/util/*.test.mjs',
]
const HOOK = path.join(here, 'mutation-hook.mjs')

const B = 'util/buy-basket.ts'
const O = 'util/order.ts'
const V = 'util/verify-swap.ts'
const OB = 'data-access/basket-orders.ts'
const MUTATIONS = [
  { name: 'a quote for another token than the asset snapshot is made', file: 'features/shelf/util/buy.ts', from: 'if (asset && asset.mint !== outputMint) throw new Error(WRONG_TOKEN)', to: 'if (false) throw new Error(WRONG_TOKEN)', red: ['refused when quoted'] },
  { name: 'a quote for another token than the asset snapshot is bought', file: 'features/shelf/util/buy.ts', from: 'if (asset && asset.mint !== q.outputMint) throw new Error(WRONG_TOKEN)', to: 'if (false) throw new Error(WRONG_TOKEN)', red: ['refused when bought'] },
  { name: 'buy accepts 90% of the quoted shares', file: B, from: 'const MIN_OUT_PERCENT = 98n', to: 'const MIN_OUT_PERCENT = 90n', red: ['price moved between quote and buy'] },
  { name: 'impact limit is exclusive', file: B, from: 'if (impact > MAX_IMPACT_PCT)', to: 'if (impact >= MAX_IMPACT_PCT)', red: ['price impact'] },
  { name: "a quote of exactly the age limit is stale",file: "util/buy-basket.ts",from: "return !(age <= maxAge && age >= -MAX_QUOTE_AHEAD_MS)",to: "return !(age < maxAge && age >= -MAX_QUOTE_AHEAD_MS)",red: ["exactly 120 seconds old","a review 120 seconds old buys","121 seconds old"] },
  { name: "a quote of twice the age limit is fresh",file: "util/buy-basket.ts",from: "return !(age <= maxAge && age >= -MAX_QUOTE_AHEAD_MS)",to: "return !(age <= maxAge * 2 && age >= -MAX_QUOTE_AHEAD_MS)",red: ["gates:"] },
  { name: 'exact USDC is refused', file: B, from: 'if (have.usdcMicros < micros)', to: 'if (have.usdcMicros <= micros)', red: ['low USDC', 'retry needs USDC only'] },
  { name: 'short USDC is allowed', file: B, from: 'if (have.usdcMicros < micros)', to: 'if (have.usdcMicros < micros - 1)', red: ['low USDC', 'retry needs USDC for the sum'] },
  { name: 'exact SOL is refused', file: B, from: 'if (have.lamports < lamports)', to: 'if (have.lamports <= lamports)', red: ['low SOL', 'retry needs SOL only'] },
  { name: 'a changed transaction is accepted', file: B, from: 'if (!sameBytes(signed[i].messageBytes, txs[i].messageBytes))', to: 'if (false)', red: ['altered transaction'] },
  { name: 'every approval carries one transaction', file: B, from: 'const groups = chunks(built, support.maxPerRequest)', to: 'const groups = chunks(built, 1)', red: ['max'] },
  { name: 'missing max counts as ten', file: B, from: 'Number.isInteger(max) && max > 0 ? max : 1', to: 'Number.isInteger(max) && max > 0 ? max : 10', red: ['max'] },
  { name: 'sign-and-send is never used', file: B, from: "? 'signAndSend'\n        : 'none'", to: "? 'none'\n        : 'none'", red: ['sign-and-send'] },
  { name: 'a failing simulation is signed anyway', file: V, from: 'if (sim.value.err) throw new SimulationFailed(', to: 'if (false) throw new SimulationFailed(', red: ['failing simulation'] },
  { name: 'buy does not check that nothing was bought', file: B, from: '    assertNoOrder(week, quoted.owner)\n    const support', to: '    const support', red: ['same quote cannot be bought twice'] },
  { name: 'an approval is sent before the next opens only after it is saved', file: B, from: 'save(legs)\n        await opts.afterGroup?.()', to: 'await opts.afterGroup?.()\n        save(legs)', red: ['all legs succeed: one approval'] },
  { name: 'a sell cannot close the wallet own wrapped SOL account', file: V, from: 'ataCreates.includes(account) || account === wsolAta', to: 'ataCreates.includes(account) || (inMint === WSOL && account === wsolAta)', red: ['selling: stock in', 'a temporary wSOL account created'] },
  { name: 'any account of the wallet may be closed', file: V, from: 'ataCreates.includes(account) || account === wsolAta', to: 'true', red: ['a temporary wSOL account created'] },
  { name: 'a verifier amount check is skipped', file: 'util/verify-swap.ts', from: 'if (r.inAmount > inAmount || r.inAmount < lowest)', to: 'if (false)', red: ['a different USDC amount'] },
  { name: 'a verifier lets a route spend more than shown', file: 'util/verify-swap.ts', from: 'if (r.inAmount > inAmount || r.inAmount < lowest)', to: 'if (r.inAmount > inAmount + 1n || r.inAmount < lowest)', red: ['a different USDC amount'] },
  { name: 'a verifier lets a route spend under 95%', file: 'util/verify-swap.ts', from: 'if (r.inAmount > inAmount || r.inAmount < lowest)', to: 'if (r.inAmount > inAmount || r.inAmount < lowest - 1n)', red: ['a different USDC amount'] },
  { name: 'ground truth: debit not checked', file: V, from: 'if (spentIn > g.inAmount || spentIn < lowest) bad(', to: 'if (false) bad(', red: ['showing wrongDebit'] },
  { name: 'ground truth: a debit above the amount is allowed', file: V, from: 'if (spentIn > g.inAmount || spentIn < lowest) bad(', to: 'if (spentIn > g.inAmount + 1n || spentIn < lowest) bad(', red: ['F5 must fail'] },
  { name: 'ground truth: a debit under 95% is allowed', file: V, from: 'if (spentIn > g.inAmount || spentIn < lowest) bad(', to: 'if (spentIn > g.inAmount || spentIn < lowest - 1n) bad(', red: ['F5 must fail'] },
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
  { name: 'one miss expires a leg', file: O, from: 'export const EXPIRY_MISSES = 2', to: 'export const EXPIRY_MISSES = 1', red: ['one look past the limit'] },
  { name: 'a processed signature counts as confirmed', file: O, from: "if (st.confirmation === 'confirmed' || st.confirmation === 'finalized')", to: 'if (true)', red: ['part of the basket confirmed'] },
  { name: 'a chain error is ignored', file: O, from: 'if (st.err != null)', to: 'if (false)', red: ['mixed results'] },
  { name: 'short SOL is allowed', file: B, from: 'if (have.lamports < lamports)', to: 'if (have.lamports < lamports - 1)', red: ['low SOL', 'retry needs SOL for the sum'] },
  { name: 'retry offers a leg still inside its window', file: O, edits: [
      { from: "l.status === 'failed' || l.status === 'expired'", to: "l.status === 'failed' || l.status === 'expired' || l.status === 'sent'" },
      { from: ' && obs.blockHeight > l.lastValidBlockHeight', to: '' },
      { from: 'if (!(canRetry(l) && !locked.has(l.assetId))) return false', to: 'if (!canRetry(l)) return false' },
    ], red: ['still waiting inside its window'] },
  { name: 'retry offers a leg the chain did not search', file: O, from: ' && !!obs.searched && obs.blockHeight > l.lastValidBlockHeight', to: ' && obs.blockHeight > l.lastValidBlockHeight', red: ['offered only when the read that offers it was clean'] },
  { name: 'retry goes ahead on an unreadable chain', file: O, from: 'if (reads.includes(false)) throw new OrderError(UNREADABLE)', to: '', red: ['one failed read of the chain'] },
  { name: 'retry ignores a newer order that holds the week', file: O, from: 'if (otherOrderHolds(store.all(), fresh)) return []', to: '', red: ['A16: an old order is not retryable'] },
  { name: 'a leg cannot be retried while its company is held', file: O, from: 'if (!(canRetry(l) && !locked.has(l.assetId))) return false', to: 'if (!canRetry(l)) return false', red: ['a failed leg is not retried from its own order while a restarted leg'] },
  { name: 'the wallet is asked with the blockhash of the quote', file: B, from: 'const group = opts.refresh ? await opts.refresh(group0) : group0\n        announce', to: 'const group = group0\n        announce', red: ['fresh blockhash: every transaction'] },
  { name: 'sign-and-send is asked with the blockhash of the quote', file: B, from: 'const group = opts.refresh ? await opts.refresh(group0) : group0\n      announce', to: 'const group = group0\n      announce', red: ['a wallet that signs and sends is asked with a blockhash'] },
  { name: 'the fresh blockhash is read at processed', file: B, from: ".getLatestBlockhash({ commitment: 'confirmed' })", to: ".getLatestBlockhash({ commitment: 'processed' })", red: ['fresh blockhash: every transaction'] },
  { name: 'the saved limit is the one from the quote', file: B, from: 'lastValidBlockHeight: Number(latest.lastValidBlockHeight), startSlot', to: 'startSlot', red: ['fresh blockhash: every transaction'] },
  { name: 'a late signature is sent anyway', file: O, from: "if (l.status === 'signed' && !l.walletSent && height > l.lastValidBlockHeight)", to: "if (false)", red: ['late signature: an approval left open', 'expireLate:'] },
  { name: 'a late signature is checked at processed', file: B, from: "expireLate(orderStore, orderId, Number(await mainnetRpc.getBlockHeight({ commitment: 'confirmed' })", to: "expireLate(orderStore, orderId, Number(await mainnetRpc.getBlockHeight({ commitment: 'processed' })", red: ['late signature: an approval left open'] },
  { name: 'a wallet-sent leg can auto-expire', file: O, from: 'if (!leg.walletSent && obs.searched && obs.blockHeight > leg.lastValidBlockHeight)', to: 'if (obs.searched && obs.blockHeight > leg.lastValidBlockHeight)', red: ['a leg the wallet sent never expires by itself'] },
  { name: 'an unsearched look can expire a leg', file: O, from: 'if (!leg.walletSent && obs.searched && obs.blockHeight', to: 'if (!leg.walletSent && obs.blockHeight', red: ['clean misses past lastValidBlockHeight'] },
  { name: 'the limit itself is already expired', file: O, from: 'obs.blockHeight > leg.lastValidBlockHeight) {', to: 'obs.blockHeight >= leg.lastValidBlockHeight) {', red: ['at the limit it stays sent', 'still waiting inside its window'] },
  { name: 'two looks need no gap', file: O, from: 'export const EXPIRY_GAP_MS = 15_000', to: 'export const EXPIRY_GAP_MS = 0', red: ['clean misses past lastValidBlockHeight'] },
  { name: 'a clean look does not reset the misses', file: O, from: 'return leg.misses ? { ...leg, misses: 0, updatedAt: now } : leg', to: 'return leg', red: ['clean misses past lastValidBlockHeight'] },
  { name: 'the height and slot are read at processed', file: OB, from: "const { blockHeight, absoluteSlot } = await mainnetRpc.getEpochInfo({ commitment: 'confirmed' })", to: "const { blockHeight, absoluteSlot } = await mainnetRpc.getEpochInfo({ commitment: 'processed' })", red: ['chain.observe reads height and slot in one call'] },
  { name: 'a look reports it searched even when it did not', file: OB, from: 'let searched = Number(context.slot) >= Number(absoluteSlot)', to: 'let searched = true', red: ['a node whose answer is behind the slot'] },
  { name: 'a basket with a sent leg is complete', file: B, from: "complete: order.legs.every((l) => l.status === 'confirmed')", to: "complete: order.legs.every((l) => l.status !== 'failed')", red: ['late signature: an approval left open'] },
  { name: 'legs left behind by a failed approval are dropped from the order', file: B, from: 'commit(rest.map((b) => stopped(b.spec.assetId, why)))', to: 'commit([])', red: ['wallet declines the second approval', 'wallet returns fewer transactions on the second approval'] },
  { name: 'a planned leg is missing from the order before the first approval', file: B, from: 'legs: [...built.map((b) => stoppedLeg(b, NOT_SENT)), ...refused],', to: 'legs: [...built.slice(0, 1).map((b) => stoppedLeg(b, NOT_SENT)), ...refused],', red: ['killed while the second approval is open'] },
  { name: 'a leg refused at buy time is dropped from the order', file: B, from: 'legs: [...built.map((b) => stoppedLeg(b, NOT_SENT)), ...refused],', to: 'legs: built.map((b) => stoppedLeg(b, NOT_SENT)),', red: ['a leg refused at buy time', 'failing simulation at buy time'] },
  { name: 'a skipped leg loses its reason', file: B, from: "legOf(b, { status: 'failed', signature: '', tx: '', lastValidBlockHeight: 0, error: reason })", to: "legOf(b, { status: 'failed', signature: '', tx: '', lastValidBlockHeight: 0, error: null })", red: ['a leg refused at buy time', 'failing simulation at buy time'] },
  { name: 'release needs no waiting', file: O, from: 'export const RELEASE_AFTER_MS = 10 * 60_000', to: 'export const RELEASE_AFTER_MS = 0', red: ['one millisecond short of ten minutes'] },
  { name: 'release needs no confirmation from the user', file: O, from: "if (!userConfirmedNoPurchase) return 'needs-confirmation'", to: '', red: ['after ten minutes with a clean empty history it still needs the user'] },
  { name: 'release goes ahead on an unreadable history', file: O, from: '    throw new OrderError(UNREADABLE)\n  }\n  const { hits, candidates, clear } = unclaimed(store, { orderId, assetId }, seen)', to: '    seen = { found: [], unreadable: [] }\n  }\n  const { hits, candidates, clear } = unclaimed(store, { orderId, assetId }, seen)', red: ['a history that cannot be read keeps the lock'] },
  { name: 'two candidates in the history are guessed', file: O, from: 'clear: hits.length === 1 && !unreadable.length', to: 'clear: hits.length >= 1 && !unreadable.length', red: ['two candidates are never guessed'] },
  { name: 'one readable match and one unreadable are guessed', file: O, from: 'clear: hits.length === 1 && !unreadable.length', to: 'clear: hits.length >= 1', red: ['a version 2 transaction the node cannot read'] },
  { name: 'a signature already in an order is adopted again', file: O, from: '.filter((s) => s && !known.has(s))', to: '.filter((s) => s)', red: ['"none of these" remembers them'] },
  { name: 'restart never looks up an unknown leg', file: O, from: 'o.legs.filter(isIntent).map((l) => resolveUnknown(', to: 'o.legs.filter(() => false).map((l) => resolveUnknown(', red: ['GAP: sign-and-send wallet sent the transactions'] },
  { name: 'restart never looks at an expired leg again', file: O, from: "o.legs.filter((l) => l.status === 'expired').map((l) => observeLeg(", to: "o.legs.filter(() => false).map((l) => observeLeg(", red: ['found on every open, also once its order is older'] },
  { name: 'history is not searched', file: 'data-access/basket-orders.ts', from: 'searchTransactionHistory: true', to: 'searchTransactionHistory: false', red: ['lands late', 'chain.observe'] },
  { name: 'preflight is processed', file: 'data-access/basket-orders.ts', from: "preflightCommitment: 'confirmed'", to: "preflightCommitment: 'processed'", red: ['chain.send'] },
  { name: 'settleOrder starts a loop per call', file: 'data-access/basket-orders.ts', from: 'if (live) return live as Promise<Order | undefined>', to: '', red: ['share one loop'] },
  { name: 'budget lower bound is open', file: 'data-access/spend-store.ts', from: 'budgetMicros < MIN_BUDGET_MICROS', to: 'budgetMicros <= MIN_BUDGET_MICROS', red: ['weekly budget'] },
  { name: 'country is not upper-cased', file: 'data-access/spend-store.ts', from: 'code.trim().toUpperCase()', to: 'code.trim()', red: ['country is two letters', 'every change is on disk'] },
  { name: "single buy: impact over 1% passes", file: "shelf/util/buy.ts", from: "if (!(impact <= MAX_IMPACT_PCT))", to: "if (false)", red: ["price impact of 1.01%"] },
  { name: "single buy: impact of exactly 1% is refused", file: "shelf/util/buy.ts", from: "if (!(impact <= MAX_IMPACT_PCT))", to: "if (!(impact < MAX_IMPACT_PCT))", red: ["price impact of 1.01%"] },
  { name: "single buy: a stale quote is bought",file: "shelf/util/buy.ts",from: "if (quoteStale(q.at)) throw",to: "if (false) throw",red: ["121 seconds old"] },
  { name: "a quote with no time is fresh",file: "util/buy-basket.ts",from: "const age = Date.now() - (at ?? NaN)",to: "const age = Date.now() - (at ?? Date.now())",red: ["121 seconds old"] },
  { name: "lag: the first -32016 is final", file: V, from: "if (n >= LAG_RETRIES) throw new NetworkBehind()", to: "if (n >= 0) throw new NetworkBehind()", red: ["answers -32016 twice"] },
  { name: "lag: a node that is behind is asked without end", file: V, from: "if (n >= LAG_RETRIES) throw new NetworkBehind()", to: "if (n >= LAG_RETRIES + 5) throw new NetworkBehind()", red: ["always behind is asked 4 times"] },
  { name: "lag: the lag is not named", file: V, from: "if (n >= LAG_RETRIES) throw new NetworkBehind()", to: "if (n >= LAG_RETRIES) throw e", red: ["always behind is asked 4 times"] },
  { name: "funds are not checked",file: "util/verify-swap.ts",from: "    assertFunds(x, v, before.value.map((a) => (a === null ? null : fromJson(a as never))), BigInt(floor!) * BigInt(opened))\n",to: "",red: ["short wallet: 1 USDC","no SOL for the network fee"] },
  { name: "exact USDC is refused", file: V, from: "if (held < v.inAmount)", to: "if (held <= v.inAmount)", red: ["no SOL for the network fee"] },
  { name: "USDC one micro short is allowed", file: V, from: "if (held < v.inAmount)", to: "if (held + 1n < v.inAmount)", red: ["short wallet: 1.999999 USDC"] },
  { name: "exact SOL for the fee is refused", file: V, from: "if (sol < fee) throw new NotEnough(", to: "if (sol <= fee) throw new NotEnough(", red: ["no SOL for the network fee"] },
  { name: "one lamport short of the fee is allowed", file: V, from: "if (sol < fee) throw new NotEnough(", to: "if (sol + 1n < fee) throw new NotEnough(", red: ["no SOL for the network fee"] },
  { name: "rent of exactly the cap is refused", file: V, from: "if (BigInt(rent!) > MAX_RENT_LAMPORTS)", to: "if (BigInt(rent!) >= MAX_RENT_LAMPORTS)", red: ["rent: a quote with account rent of 0.01 SOL"] },
  { name: "rent one lamport over the cap is allowed", file: V, from: "if (BigInt(rent!) > MAX_RENT_LAMPORTS)", to: "if (BigInt(rent!) > MAX_RENT_LAMPORTS + 1n)", red: ["rent: a quote with account rent of 0.01 SOL"] },
  { name: "accounts that changed are not read again", file: V, from: "steady: watched((await read()).value) === watched(before.value)", to: "steady: ((await read()), true)", red: ["account race"] },
  { name: "every account of the swap decides the race check, a pool's included", file: V, from: "steady: watched((await read()).value) === watched(before.value)", to: "steady: safeJson((await read()).value) === safeJson(before.value)", red: ["an account that is not the wallet's and not one to be opened changes"] },
  { name: "only the wallet's accounts decide the race check, the output account to be opened included, is dropped", file: V, from: "a === null || keys[i] === x.owner || !!ownedToken(fromJson(a as never), ownerBytes)", to: "keys[i] === x.owner || !!ownedToken(fromJson(a as never), ownerBytes)", red: ["account race"] },
  { name: "one change of the accounts is final", file: V, from: "if (n >= ACCOUNT_READS) bad(", to: "if (n >= 1) bad(", red: ["account race"] },
  { name: "accounts are read again without end", file: V, from: "if (n >= ACCOUNT_READS) bad(", to: "if (n >= ACCOUNT_READS + 5) bad(", red: ["account race"] },
  { name: "a declined first approval leaves the order", file: B, from: "      dropOrder(orderStore, order.id)\n      throw e\n    }\n    return await afterSigning(", to: "      throw e\n    }\n    return await afterSigning(", red: ["declines leaves no order","declined at the first approval"] },
  { name: "a wallet that never answers is waited for", file: B, from: "if (Date.now() >= last) {", to: "if (false) {", red: ["approval time:"] },
  { name: "a timeout at the first approval throws", file: B, from: "if (first && !(e instanceof ApprovalTimeout)) {", to: "if (first) {", red: ["answers after the time is over sends nothing"] },
  { name: "possible matches ignore transactions that cannot be read", file: O, from: "candidates: [...hits, ...unreadable], clear: hits.length === 1 && !unreadable.length", to: "candidates: hits, clear: hits.length === 1", red: ["version 2 transaction the node cannot read"] },
  { name: "possible matches do not hold the week", file: O, from: "isPending(l) || !!l.candidates?.length", to: "isPending(l)", red: ["a released leg that finds two matches"] },
  { name: "a signature that was not offered can be picked", file: O, from: "if (!leg?.candidates?.includes(signature)) throw", to: "if (!leg) throw", red: ["\"none of these\" remembers"] },
  { name: "declined matches are offered again",file: "util/order.ts",from: "declined: [...(l.declined ?? []), ...(l.candidates ?? [])],",to: "declined: l.declined,",red: ["\"none of these\" remembers"] },
  { name: 'a single buy waits for a sign-only wallet for ever', file: 'util/buy.ts', from: ';[signed] = await withinApproval(wallet.signTransactions([tx]))', to: ';[signed] = await wallet.signTransactions([tx])', red: ['a single buy with a sign-only wallet that answers after'] },
  { name: 'a single buy waits for a sign-and-send wallet for ever', file: 'util/buy.ts', from: ';[sig] = await withinApproval(wallet.signAndSendTransaction([tx], BigInt(q.contextSlot ?? 0)))', to: ';[sig] = await wallet.signAndSendTransaction([tx], BigInt(q.contextSlot ?? 0))', red: ['a single buy with a sign-and-send wallet that never answers'] },
  { name: 'a single buy that timed out frees the stock for a second buy', file: 'util/buy.ts', from: "if (e instanceof ApprovalTimeout) throw new Error(e.message + ' Check your wallet before buying again.')", to: "if (e instanceof ApprovalTimeout) { releaseIntents(shelfStore, id, [q.outputMint], e.message); throw new Error(e.message + ' Check your wallet before buying again.') }", red: ['a single buy with a sign-and-send wallet that never answers'] },
  { name: 'a sale waits for its wallet for ever', file: B, from: 'withinApproval(wallet.signTransactions(txs))', to: 'wallet.signTransactions(txs)', red: ['a sale whose wallet answers after the time is over'] },
  { name: 'after a restart a signed leg is never sent again', file: O, edits: [{ from: "      await broadcast(store, chain, o.id, clock)\n      await Promise.all(\n        o.legs.filter(isIntent)", to: "      await Promise.all(\n        o.legs.filter(isIntent)" }, { from: 'if (round % 5 === 0) await push(', to: 'if (false) await push(' }], red: ['kill sweep, single buy paid in USDC, sign-only', 'kill sweep, single buy paid in SOL, sign-only', 'kill sweep, sale', 'kill sweep, Retry of a failed leg, sign-only'] },
  { name: 'a purchase found in the wallet history is not adopted', file: O, from: "  if (clear) {\n    if (isIntent(leg)) adoptSignatures", to: "  if (false) {\n    if (isIntent(leg)) adoptSignatures", red: ['kill sweep, single buy paid in USDC, sign-and-send', 'kill sweep, single buy paid in SOL, sign-and-send', 'kill sweep, Retry of a failed leg, sign-and-send'] },
  { name: 'a single buy is saved only after the wallet has answered', file: 'util/buy.ts', edits: [{ from: "    open()\n    let sig: Uint8Array | undefined", to: "    let sig: Uint8Array | undefined" }, { from: "    const signature = sig ? getBase58Decoder()", to: "    open()\n    const signature = sig ? getBase58Decoder()" }], red: ['kill sweep, single buy paid in USDC, sign-and-send', 'kill sweep, single buy paid in SOL, sign-and-send'] },
  { name: 'a SOL buy short by one lamport is allowed', file: V, from: 'if (sol < v.inAmount + fee)', to: 'if (sol + 1n < v.inAmount + fee)', red: ['a wallet one lamport short of the amount, the network fee'] },
  { name: 'a SOL buy with exactly the sum is refused', file: V, from: 'if (sol < v.inAmount + fee)', to: 'if (sol <= v.inAmount + fee)', red: ['a wallet one lamport short of the amount, the network fee'] },
  { name: 'a SOL buy forgets the network fee', file: V, from: 'if (sol < v.inAmount + fee)', to: 'if (sol < v.inAmount)', red: ['a wallet one lamport short of the amount, the network fee'] },
  { name: 'retry review: a review of another basket buys', file: B, from: 'if (!quoted || quoted.orderId !== orderId) throw', to: 'if (!quoted) throw', red: ['no review, a review of another basket'] },
  { name: "retry review: a stale review buys",file: "util/buy-basket.ts",from: "if (quoteStale(quoted.at)) throw new BasketError('This review",to: "if (false) throw new BasketError('This review",red: ["a review 120 seconds old buys"] },
  { name: 'retry review: shares are held only to the old retry floor', file: B, from: "      MIN_OUT_PERCENT,\n      new Map(pairs.map", to: "      95n,\n      new Map(pairs.map", red: ['shares at 98% of the review'] },
  { name: 'retry review: shares are not held to the review at all', file: B, from: "new Map(pairs.map((p) => [p.q.assetId, p.q.outAmount]))", to: "new Map(pairs.map((p) => [p.q.assetId, '0']))", red: ['shares at 98% of the review'] },
  { name: 'retry review: a rise in fees over the review is not checked', file: B, from: 'if (feesRoseOver(reviewed.reduce(', to: 'if (false && feesRoseOver(reviewed.reduce(', red: ['fees plus rent a fifth above the review'] },
  { name: 'retry review: the review rent is left out of the fee check', file: B, from: 's + q.feeLamports + q.rentLamports, 0)', to: 's + q.feeLamports, 0)', red: ['fees plus rent a fifth above the review'] },
  { name: 'retry review: a leg that was not reviewed is bought with another leg review', file: B, from: 'return q ? [{ l, q }] : []', to: 'return [{ l, q: q ?? quoted.legs[0] }]', red: ['a leg that was not in the review is not bought'] },
  { name: "retry review: the review refuses a price that moved since the first attempt",file: "util/buy-basket.ts",from: "MIN_OUT_PERCENT, new Map(), refs)\n  const skipped = [...refused, ...unbuilt]",to: "MIN_OUT_PERCENT, new Map(open.map((l) => [l.assetId, l.outAmount])), refs)\n  const skipped = [...refused, ...unbuilt]",red: ["retry review shows today"] },
  { name: 'retry review: the review refuses fees that rose since the first attempt', file: B, from: "  const legs: QuotedLeg[] = built.map((p) => {\n    const shares = sharesFromRaw(rawUiAmount(p.outAmount, p.spec.decimals), p.spec.multiplier)\n    if (shares === null) throw new BasketError('The share size of ' + p.spec.name", to: "  if (feesRoseOver(open.reduce((s, l) => s + (l.feeLamports ?? NaN) + (l.rentLamports ?? NaN), 0), lamportsFor(built))) throw new FeeRise('x')\n  const legs: QuotedLeg[] = built.map((p) => {\n    const shares = sharesFromRaw(rawUiAmount(p.outAmount, p.spec.decimals), p.spec.multiplier)\n    if (shares === null) throw new BasketError('The share size of ' + p.spec.name", red: ['the review of a Retry shows the higher fees'] },
  {"name":"r9: a route that empties a stake account passes","file":"util/verify-swap.ts","from":"if (at.length && (!q ||","to":"if (false && at.length && (!q ||","red":["balances: a route that empties a stake account the wallet controls is","balances: a route that hands the withdraw authority of a stake account"]},
  {"name":"r9: control of an owned account may move","file":"util/verify-swap.ts","from":"at.some((o) => !sameBytes(q.data, ownerBytes, o, o + 32, 0))","to":"false","red":["balances: a route that hands the withdraw authority of a stake account"]},
  {"name":"r9: rent of new accounts is not part of the funds check","file":"util/verify-swap.ts","from":"BigInt(floor!) * BigInt(opened))","to":"0n)","red":["SOL buy: a wallet one lamport short of the amount, the network fee and","ordinary: dollars but only 0.001 SOL: the refusal says SOL is short an","retry needs SOL only for the retried leg: fee and rent of one account"]},
  {"name":"r9: declined matches are not remembered across orders","file":"util/order.ts","edits":[{"from":"(mine ? (l.declined ?? []) : (l.candidates ?? []))","to":"(mine ? [] : (l.candidates ?? []))"}],"red":["matches: after \"none of these\" and a release, Retry is offered: a decl","matches: \"none of these\" on a single buy lets the person buy that stoc","possible matches: \"none of these\" remembers them, they are never offer"]},
  {"name":"r9: a judged leg keeps its possible matches","file":"util/order.ts","from":"({ ...judge(l, obs, clock.now()), candidates: undefined })","to":"({ ...judge(l, obs, clock.now()) })","red":["unknown leg: a leg with possible matches whose own signature then show"]},
  {"name":"r9: a released leg can be dropped","file":"util/order.ts","from":"!l.prevSignatures.length && !l.released &&","to":"!l.prevSignatures.length &&","red":["drop: a leg the wallet was handed and that was then released stays on"]},
  {"name":"r9: a retry forgets a release","file":"util/order.ts","edits":[{"from":"      released: old.released,\n","to":""}],"red":["drop: a leg the wallet was handed and that was then released stays on","unknown leg: matches the person declined are never offered again, also"]},
  {"name":"r9: a retry forgets declined matches","file":"util/order.ts","edits":[{"from":"      declined: old.declined,\n","to":""}],"red":["unknown leg: matches the person declined are never offered again, also"]},
  {"name":"r9: a retry forgets the start slot of the first try","file":"util/order.ts","from":"startSlot: old.startSlot ?? f.startSlot,","to":"startSlot: f.startSlot,","red":["retry: the start slot of the first try is kept, so a purchase that lan"]},
  {"name":"r9: a fee rise of any size under the floor is a rise","file":"util/buy-basket.ts","from":"(now * 5 > approved * 6 && now - approved > FEE_RISE_FLOOR_LAMPORTS)","to":"now * 5 > approved * 6","red":["ordinary: someone who already holds the stock is not stopped because t"]},
  {"name":"r9: an unreadable fee passes the rise check","file":"util/buy-basket.ts","from":"!Number.isFinite(now) || (now * 5","to":"(now * 5","red":["fees: a fee that cannot be read, or one that was never approved, count"]},
  {"name":"r9: a wrapped SOL close needs no agreement","file":"util/buy-basket.ts","from":"if (unwrapsLamports > 0 && !agreed)","to":"if (false)","red":["SOL buy: 1 wrapped SOL the wallet already held is not unwrapped withou","wrapped SOL, basket: the buy is refused until the review says the unwr","wrapped SOL, retry: the retry is refused until the review says the unw"]},
  {"name":"r9: a basket buys without the unwrap agreed","file":"util/buy-basket.ts","from":"join('. '))\n    assertUnwrapAgreed(Math.max(0, ...built.map((b) => b.unwrapsLamports)), quoted.unwrapOk, quoted.cost.unwrapsLamports)\n","to":"join('. '))\n","red":["wrapped SOL, basket: the buy is refused until the review says the unwr"]},
  {"name":"r9: a retry buys without the unwrap agreed","file":"util/buy-basket.ts","from":"Review the retry again.')\n    assertUnwrapAgreed(Math.max(0, ...built.map((b) => b.unwrapsLamports)), quoted.unwrapOk, quoted.cost.unwrapsLamports)\n","to":"Review the retry again.')\n","red":["wrapped SOL, retry: the retry is refused until the review says the unw"]},
  {"name":"r9: a sale runs without the unwrap agreed","file":"util/sell.ts","from":"        assertUnwrapAgreed(prep.unwrapsLamports, quoted.unwrapOk, quoted.unwrapsLamports, SellError)\n","to":"","red":["wrapped SOL, sale: the sale is refused until the review says the unwra"]},
  {"name":"r9: a single buy runs without the unwrap agreed","file":"util/buy.ts","from":"    assertUnwrapAgreed(cost.unwrapsLamports, q.unwrapOk, q.cost?.unwrapsLamports ?? 0, Error)\n","to":"","red":["SOL buy: 1 wrapped SOL the wallet already held is not unwrapped withou"]},
  {"name":"r9: a basket does not report the unwrap","file":"util/buy-basket.ts","from":"unwrapsLamports: Number(truth.unwrapped),","to":"unwrapsLamports: 0,","red":["wrapped SOL, basket: the quote says that 1 wrapped SOL will be turned","wrapped SOL, basket: the buy is refused until the review says the unwr","wrapped SOL, retry: the retry is refused until the review says the unw"]},
  {"name":"r9: a sale does not report the unwrap","file":"util/sell.ts","from":"unwrapsLamports: Number(unwrapped),","to":"unwrapsLamports: 0,","red":["wrapped SOL, sale: the quote says that 1 wrapped SOL will be turned in","wrapped SOL, sale: the sale is refused until the review says the unwra"]},
  {"name":"r9: a single buy does not report the unwrap","file":"util/buy.ts","from":"unwrapsLamports: Number(truth.unwrapped)","to":"unwrapsLamports: 0","red":["SOL buy: 1 wrapped SOL the wallet already held is not unwrapped withou","SOL buy: sent by the wallet, app killed, wallet with 1 wrapped SOL tha","wrapped SOL, single buy: the quote says that 1 wrapped SOL will be tur"]},
  {"name":"r9: a sale locks every wallet on the phone","file":"util/sell-math.ts","from":"(owner === undefined || o.owner === owner) && ","to":"","red":["locks: one wallet with an unfinished sale does not stop another wallet","a sale in flight locks only the wallet that made it"]},
  {"name":"r9: a sale check ignores whose sale it is","file":"util/sell.ts","from":"hasPendingSale(getSells(), mint, owner)","to":"hasPendingSale(getSells(), mint)","red":["locks: one wallet with an unfinished sale does not stop another wallet"]},
  {"name":"r9: a sale forgets its start slot","file":"util/sell.ts","from":"          startSlot: prep.startSlot,\n","to":"","red":["sale: an expired sale is not sold again when the node has dropped the"]},
  {"name":"r9: the wallet is asked what it supports without end","file":"util/buy-basket.ts","from":"const SUPPORT_ANSWER_MS = 60_000","to":"const SUPPORT_ANSWER_MS = 1e12","red":["approval time: a wallet that never answers the question what it suppor"]},
  {"name":"r9: a single buy reads the blockhash before the wallet is opened for support","file":"util/buy.ts","edits":[{"from":"    const signOnly = typeof wallet.signTransactions === 'function' && (await walletSupport(wallet, owner)).mode === 'sign'\n","to":""},{"from":"    const latest = read.value\n","to":"    const latest = read.value\n    const signOnly = typeof wallet.signTransactions === 'function' && (await walletSupport(wallet, owner)).mode === 'sign'\n"}],"red":["approval time: a single buy reads its time limit after the wallet was"]},
  {"name":"r9: a late signature is not noticed before sending a single buy","file":"util/buy.ts","from":"        expireLate(shelfStore, id, Number(await","to":"        void (shelfStore, id, Number(await","red":["explorer link: on the saved order, a bought leg is on chain, a leg the","approval time: a single buy signed after its limit is recorded expired"]},
  {"name":"r9: a late single buy is sent anyway","file":"util/buy.ts","from":"if (shelfStore.all().find((o) => o.id === id)?.legs[0].status === 'expired')","to":"if (false)","red":["explorer link: on the saved order, a bought leg is on chain, a leg the","approval time: a single buy signed after its limit is recorded expired"]},
  {"name":"r9: a review stamped far ahead is fresh","file":"util/buy-basket.ts","from":"return !(age <= maxAge && age >= -MAX_QUOTE_AHEAD_MS)","to":"return !(age <= maxAge)","red":["quote age: a retry review stamped an hour ahead of the phone clock, be","quote age: a basket review stamped an hour ahead of the phone clock, b","quote age: a single buy review stamped an hour ahead of the phone cloc"]},
  {"name":"r9: the SOL price age counts by the phone date","file":"util/buy.ts","from":"Math.max(asset.heardAt !== undefined ? performance.now() - asset.heardAt : 0, Date.now() - (asset.heardWall ?? served))","to":"asset.heardAt !== undefined ? performance.now() - asset.heardAt : Date.now() - served","red":["SOL price: heard five hours ago is refused","SOL price: its age is the larger of the two clocks"]},
  {"name":"r9: a retry review uses the share size of the first try","file":"util/buy-basket.ts","from":": {}), multiplier: multiplier! })","to":": {}) })","red":["retry: a stock that split ten for one since the first try can still be"]},
  {"name":"r9: a retry buys with the share size of the first try","file":"util/buy-basket.ts","from":"symbol: p.q.symbol, multiplier: p.q.multiplier }))","to":"symbol: p.q.symbol }))","red":["retry: a stock that split ten for one since the first try can still be"]},
  {"name":"r9: a retry review offers a leg the service says is not buyable","file":"util/buy-basket.ts","from":": !s.buyable\n        ? (s.reason","to":": false\n        ? (s.reason","red":["retry: a stock our service says cannot be bought (selling it back lose"]},
  {"name":"r9: a retry review offers a different amount","file":"util/buy-basket.ts","from":": s.micros !== l.micros\n            ? 'The quote was for a different amount'","to":": false\n            ? 'The quote was for a different amount'","red":["retry: a service that answers for another amount than the leg was boug"]},
  {"name":"r9: a retry review loses the round trip loss","file":"util/buy-basket.ts","from":"roundTripPct: served.get(p.spec.assetId)?.roundTripPct ?? null,","to":"roundTripPct: null,","red":["round trip loss the service reports today"]},
  {"name":"r9: a SOL buy with a lot extra is taken as this one","file":"data-access/basket-orders.ts","from":"const MAX_SOL_EXTRA_LAMPORTS = 10_000_000n","to":"const MAX_SOL_EXTRA_LAMPORTS = 10_000_000_000n","red":["SOL buy: a purchase of the right size that spends 10000001 lamports on","SOL buy: a purchase of the right size that spends 1000000000 lamports"]},
  {"name":"r9: a SOL buy with the usual extra is not found","file":"data-access/basket-orders.ts","from":"inMint === WSOL ? inAmount + MAX_SOL_EXTRA_LAMPORTS : inAmount","to":"inAmount","red":["kill sweep, single buy paid in SOL, sign-and-send, at every write: bou","kill sweep, single buy paid in SOL, sign-and-send, killed after the wa","SOL buy: sent by the wallet, app killed, wallet with no wrapped SOL: t"]},
  {"name":"r9: the basket repeat takes any wallet","file":"util/order.ts","from":"(owner === undefined || o.owner === owner) && o.legs.some((l) => l.status === 'confirmed')","to":"o.legs.some((l) => l.status === 'confirmed')","red":["lastBasket with an owner repeats only that wallet's newest basket"]},
  {"name":"r9: a quote does not read the share value of the stock","file":"util/buy.ts","from":"  if (asset?.decimals !== undefined) assertShareValue(base, { decimals: asset.decimals, multiplier: asset.multiplier ?? null, reference: asset.reference ?? null })\n","to":"","red":["SOL buy: a real-sized buy of a 140 dollar stock with a multiplier is b"]},
  {"name":"r9: a buy does not read the share value again before the wallet is asked","file":"util/buy.ts","from":"    if (asset) assertShareValue(q, asset)\n","to":"","red":["reference: a single buy 6% above our own price is refused before the w"]},
  {"name":"r9: the share value ignores the share multiplier","file":"util/buy.ts","from":"rawUiAmount(q.outAmount, asset.decimals), asset.multiplier)","to":"rawUiAmount(q.outAmount, asset.decimals), 1)","red":["a real-sized buy of a 140 dollar stock with a multiplier"]},
  {"name":"r9: the share value reads the wrong decimals","file":"util/buy.ts","from":"rawUiAmount(q.outAmount, asset.decimals), asset.multiplier)","to":"rawUiAmount(q.outAmount, 6), asset.multiplier)","red":["SOL buy: a real-sized buy of a 140 dollar stock with a multiplier is b","reference: a single buy 6% above our own price is refused before the w"]},
  {"name":"r9: a basket does not check the owner signature","file":"util/buy-basket.ts","from":"          assertSignedByOwner(wallet.account?.address, signed[i])\n","to":"","red":["signature: a basket whose owner signature is junk is not saved as sign","signature: a basket whose owner signature is other is not saved as sig","signature: a basket whose owner signature is none is not saved as sign"]},
  {"name":"r9: a single buy does not check the owner signature","file":"util/buy.ts","from":"      assertSignedByOwner(wallet.account?.address, signed)\n","to":"","red":["signature: a single buy whose owner signature is junk is not saved and"]},
  {"name":"r9: any signature at all passes the owner check","file":"util/buy-basket.ts","from":"ok = !!sig && ed25519.verify(sig, Uint8Array.from(tx.messageBytes), Uint8Array.from(getAddressEncoder().encode(address(owner as string))))","to":"ok = !!sig","red":["signature: a basket whose owner signature is junk is not saved as sign","signature: a basket whose owner signature is other is not saved as sig","signature: a single buy whose owner signature is junk is not saved and"]},
  {"name":"r9: a slow wallet text is saved raw","file":"util/friendly-error.ts","from":"  if (SLOW.test(text)) return WALLET_SLOW\n","to":"","red":["saved words: a send that fails with slow text is saved on the leg as o","saved words: a status check that fails with raw wallet text is saved a","a wallet timeout, a refused transaction and a refused connection becom"]},
  {"name":"r9: a refused transaction text is saved raw","file":"util/friendly-error.ts","from":"  if (REFUSED.test(text)) return read ? READ_FAILED : NETWORK_REFUSED\n","to":"","red":["saved words: a send that fails with solana text is saved on the leg as","a wallet timeout, a refused transaction and a refused connection becom"]},
  {"name":"r9: a refused wallet connection text is saved raw","file":"util/friendly-error.ts","from":"  if (DENIED.test(text)) return CONNECTION_REFUSED\n","to":"","red":["wallet words: a wallet that refuses the connection says so in one sent","a wallet timeout, a refused transaction and a refused connection becom"]},
  {"name":"r9: a failed send is saved with the raw text","file":"data-access/basket-orders.ts","from":"send: (txBase64) => rawChain.send(txBase64).catch(plain),","to":"send: (txBase64) => rawChain.send(txBase64),","red":["saved words: a send that fails with solana text is saved on the leg as","saved words: a send that fails with slow text is saved on the leg as o"]},
  {"name":"r9: a failed status check is saved with the raw text","file":"data-access/basket-orders.ts","from":"observe: (signature, since) => rawChain.observe(signature, since).catch((e) => plain(e, true)),","to":"observe: (signature, since) => rawChain.observe(signature, since),","red":["saved words: a status check that fails with raw wallet text is saved a"]},
  {"name":"r9: leaving the wallet by timeout is not known as leaving","file":"util/buy-basket.ts","from":", 'CancellationException', 'TimeoutException', 'Timed out waiting for response']","to":"]","red":["wallet words: a wallet that signs and does not send, closed or timed o"]},
  {"name":"r9: a wallet that stopped is shown with its raw text","file":"util/buy-basket.ts","from":"(plain === message(e) ? ': ' + plain :","to":"(true ? ': ' + message(e) :","red":["wallet words: a wallet that signs and sends and stops with raw text sa"]},
  {"name":"r9: a wallet that will not connect is shown with its raw text","file":"util/buy-basket.ts","from":"throw new BasketError(plain === message(e) ? 'Could not read what your wallet supports: ' + plain : plain)","to":"throw new BasketError('Could not read what your wallet supports: ' + message(e))","red":["wallet words: a wallet that refuses the connection says so in one sent"]},
  {"name":"r10: Retry values a leg with another token of the company","file":"util/buy-basket.ts","from":"s.mint !== l.mint","to":"false","red":["best price moved to another token"]},
  {"name":"r9: a leg the chain rejected has no sign of being seen","file":"util/order.ts","from":"          seen: true,\n          updatedAt: now,\n        }","to":"          updatedAt: now,\n        }","red":["explorer link: only a leg a node has reported on has a page; one that"]},
  {"name":"r9: a leg a node reported as processed has no sign of being seen","file":"util/order.ts","from":"return { ...leg, status: 'sent', misses: 0, seen: true, updatedAt: now }","to":"return { ...leg, status: 'sent', misses: 0, updatedAt: now }","red":["explorer link: only a leg a node has reported on has a page; one that"]},
  {"name":"r9: every leg with a signature has an explorer page","file":"util/order.ts","from":"!!l.signature && (l.status === 'confirmed' || l.seen === true)","to":"!!l.signature","red":["explorer link: on the saved order, a bought leg is on chain, a leg the","explorer link: only a leg a node has reported on has a page; one that"]},
  {"name":"r10: a leg that may still land is bought on another token","file":"util/order.ts","from":"if (f.mint !== old.mint && !mintMayChange(old))","to":"if (false)","red":["retry: a leg the wallet sent itself never takes another token","retry: a released sign-and-send leg that may still land"]},
  {"name":"r10: a retry review offers another token for a leg that may still land","file":"util/buy-basket.ts","from":"mintMayChange(l) && s.mint && s.decimals !== null","to":"s.mint && s.decimals !== null","red":["retry: a stock whose best price moved to another token of the same company is not valued"]},
  {"name":"r10: the old token is not kept when a leg takes another one","file":"util/order.ts","from":"prevMints: f.mint === old.mint ? old.prevMints : [...(old.prevMints ?? []), old.mint],","to":"prevMints: old.prevMints,","red":["retry: a sign-only leg that failed on chain takes the new token","retry: a leg that failed on chain, or expired on a wallet that only signs"]},
  {"name":"r10: a chain rejection is saved without a plain sentence","file":"util/order.ts","from":"'The network rejected this purchase. No stock was bought, only the network fee was paid.'","to":"'Rejected on chain'","red":["words: a purchase the chain rejected says so on the receipt"]},
  {"name":"r10: a failed read says the network refused the transaction","file":"util/friendly-error.ts","from":"return read ? READ_FAILED : NETWORK_REFUSED","to":"return NETWORK_REFUSED","red":["a failed read of the network never says a transaction was refused","words: a purchase on its way whose status read was refused"]},
  {"name":"r10: more wrapped SOL than was agreed to is unwrapped","file":"util/buy-basket.ts","from":"unwrapsLamports > approvedLamports","to":"false","red":["consent: agreeing to unwrap 1 SOL does not agree to unwrap 5 SOL that arrived since, basket","consent: agreeing to unwrap 1 SOL does not agree to unwrap 5 SOL that arrived since, single buy","wrapped SOL, sale: agreeing to the amount"]},
  {"name":"r10: a quote for one wallet is bought by another","file":"util/buy.ts","from":"q.owner !== owner || wallet.account?.address !== owner","to":"false","red":["wallet switch: a single buy reviewed for one wallet"]},
  {"name":"r10: the wallet answer is not kept when it comes late","file":"util/buy-basket.ts","from":"supportCache.set(owner, { support: got.support, at: Date.now() })","to":"","red":["support: an answer that comes after the minute is kept"]},
  {"name":"r10: a transaction one leg declined is hidden from the other legs","file":"util/order.ts","from":"(mine ? (l.declined ?? []) : (l.candidates ?? []))","to":"(mine ? (l.declined ?? []) : [...(l.declined ?? []), ...(l.candidates ?? [])])","red":["unknown leg: a purchase this leg declined is still offered to another leg"]},
  {"name":"r10: one transaction is taken by two legs","file":"util/order.ts","from":"if (heldElsewhere(","to":"if (false && heldElsewhere(","red":["unknown leg: a possible match that another leg took meanwhile"]},
  {"name":"r10: the basket gives no answer deadline","file":"util/buy-basket.ts","from":"answerBy: now + APPROVAL_ANSWER_MS","to":"answerBy: now","red":["approval: both buys and the basket say when"]},
  {"name":"r10: a single buy gives no answer deadline","file":"util/buy.ts","from":"t + APPROVAL_ANSWER_MS","to":"t","red":["approval: both buys and the basket say when"]},
]

function run(mutation) {
  const env = { ...globalThis.process.env }
  if (mutation) env.BASKET_MUTATION = JSON.stringify(mutation)
  const r = spawnSync('node', ['--import', HOOK, '--test', '--test-timeout=60000', '--test-reporter=tap', ...FILES], { cwd: repo, env, encoding: 'utf8', maxBuffer: 1 << 26 })
  const out = r.stdout + r.stderr
  const red = new Set([...out.matchAll(/^not ok \d+ - (.+)$/gm)].map((m) => m[1].replace(/ # .*$/, '')))
  return { red, out }
}

if (globalThis.process.argv[2] === '--check') {
  const sources = readdirSync(path.join(repo, 'src'), { recursive: true }).filter((f) => /\.tsx?$/.test(f)).map((f) => path.join(repo, 'src', f))
  let off = 0
  for (const m of MUTATIONS) {
    const hit = sources.filter((f) => f.endsWith('/' + m.file))
    const wrong = hit.flatMap((f) => (m.edits ?? [m]).filter(({ from }) => readFileSync(f, 'utf8').split(from).length !== 2).map(() => f))
    if (!hit.length || wrong.length) { console.log('OFF  ' + m.name + '  ' + (hit.length ? wrong.join(' ') : 'no file ' + m.file)); off++ }
  }
  console.log(MUTATIONS.length + ' mutations, ' + off + ' off the source')
  globalThis.process.exit(off ? 1 : 0)
}
const filter = globalThis.process.argv[2]
const base = run(null)
console.log('baseline: ' + base.red.size + ' red (known bugs and gaps)')
let bad = 0
const [shard, shards] = (globalThis.process.env.MUTATE_SHARD ?? '0/1').split('/').map(Number)
for (const m of MUTATIONS.filter((x, i) => (!filter || x.name.includes(filter)) && i % shards === shard)) {
  const { red, out } = run(m)
  if (/MUTATION-NO-MATCH/.test(out) || !out.includes('MUTATION-APPLIED')) {
    console.log('NOT APPLIED  ' + m.name)
    bad++
    continue
  }
  const fresh = [...red].filter((n) => !base.red.has(n))
  if (globalThis.process.env.MUTATE_NAMES) console.log(fresh.map((n) => '      ' + n.slice(0, 150)).join('\n'))
  if (!m.red.length || !fresh.length) { console.log('NO EXPECTATION  ' + m.name + '  -> ' + fresh.length + ' new red'); bad++; continue }
  const missed = m.red.filter((needle) => !fresh.some((n) => n.includes(needle)))
  if (missed.length) bad++
  console.log((missed.length ? 'SURVIVED    ' : 'killed      ') + m.name + '  -> ' + fresh.length + ' new red' + (missed.length ? '  expected but green: ' + missed.join(' | ') : ''))
}
globalThis.process.exitCode = bad ? 1 : 0
