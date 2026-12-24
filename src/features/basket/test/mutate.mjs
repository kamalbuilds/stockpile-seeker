// Proves the flow tests can fail. Each mutation breaks one source line in memory (see BASKET_MUTATION in harness.mjs), runs the flow tests
// and requires the named tests to go red. Nothing on disk is touched. Run: node src/features/basket/test/mutate.mjs [name-filter]
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../../..')
const FILES = [
  'src/features/basket/test/buy-*.test.mjs',
  'src/features/basket/test/attack-round3.test.mjs',
  'src/features/basket/test/ruling8-engine.test.mjs',
  'src/features/basket/test/spend-orders.test.mjs',
  'src/features/basket/test/ruling5-shelf.test.mjs',
  'src/features/basket/test/unknown-leg.test.mjs',
  'src/features/basket/test/retry-review.test.mjs',
  'src/features/basket/util/*.test.mjs',
]
const HOOK = path.join(here, 'mutation-hook.mjs')

const B = 'util/buy-basket.ts'
const O = 'util/order.ts'
const V = 'util/verify-swap.ts'
const OB = 'data-access/basket-orders.ts'
const MUTATIONS = [
  { name: 'buy accepts 90% of the quoted shares', file: B, from: 'const MIN_OUT_PERCENT = 98n', to: 'const MIN_OUT_PERCENT = 90n', red: ['price moved between quote and buy'] },
  { name: 'impact limit is exclusive', file: B, from: 'if (impact > MAX_IMPACT_PCT)', to: 'if (impact >= MAX_IMPACT_PCT)', red: ['price impact'] },
  { name: 'quote of exactly 120s is stale', file: B, from: 'Date.now() - quoted.at > MAX_QUOTE_AGE_MS', to: 'Date.now() - quoted.at >= MAX_QUOTE_AGE_MS', red: ['exactly 120 seconds old'] },
  { name: 'quote of 121s is fresh', file: B, from: 'Date.now() - quoted.at > MAX_QUOTE_AGE_MS', to: 'Date.now() - quoted.at > MAX_QUOTE_AGE_MS * 2', red: ['gates:'] },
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
  { name: "single buy: a stale quote is bought", file: "shelf/util/buy.ts", from: "if (!(Date.now() - (q.at ?? NaN) <= MAX_QUOTE_AGE_MS)) throw", to: "if (false) throw", red: ["121 seconds old"] },
  { name: "single buy: a quote with no time is bought", file: "shelf/util/buy.ts", from: "(q.at ?? NaN)", to: "(q.at ?? Date.now())", red: ["121 seconds old"] },
  { name: "single buy: a quote of exactly 120s is stale", file: "shelf/util/buy.ts", from: "Date.now() - (q.at ?? NaN) <= MAX_QUOTE_AGE_MS", to: "Date.now() - (q.at ?? NaN) < MAX_QUOTE_AGE_MS", red: ["121 seconds old"] },
  { name: "lag: the first -32016 is final", file: V, from: "if (n >= LAG_RETRIES) throw new NetworkBehind()", to: "if (n >= 0) throw new NetworkBehind()", red: ["answers -32016 twice"] },
  { name: "lag: a node that is behind is asked without end", file: V, from: "if (n >= LAG_RETRIES) throw new NetworkBehind()", to: "if (n >= LAG_RETRIES + 5) throw new NetworkBehind()", red: ["always behind is asked 4 times"] },
  { name: "lag: the lag is not named", file: V, from: "if (n >= LAG_RETRIES) throw new NetworkBehind()", to: "if (n >= LAG_RETRIES) throw e", red: ["always behind is asked 4 times"] },
  { name: "funds are not checked", file: V, from: "    assertFunds(x, v, before.value.map((a) => (a === null ? null : fromJson(a as never))))\n", to: "", red: ["short wallet: 1 USDC","no SOL for the network fee"] },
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
  { name: "declined matches are offered again", file: O, from: "prevSignatures: [...l.prevSignatures, ...(l.candidates ?? [])],", to: "prevSignatures: l.prevSignatures,", red: ["\"none of these\" remembers"] },
  { name: 'a single buy waits for a sign-only wallet for ever', file: 'util/buy.ts', from: ';[signed] = await withinApproval(wallet.signTransactions([tx]))', to: ';[signed] = await wallet.signTransactions([tx])', red: ['a single buy with a sign-only wallet that answers after'] },
  { name: 'a single buy waits for a sign-and-send wallet for ever', file: 'util/buy.ts', from: ';[sig] = await withinApproval(wallet.signAndSendTransaction([tx], BigInt(q.contextSlot ?? 0)))', to: ';[sig] = await wallet.signAndSendTransaction([tx], BigInt(q.contextSlot ?? 0))', red: ['a single buy with a sign-and-send wallet that never answers'] },
  { name: 'a single buy that timed out frees the stock for a second buy', file: 'util/buy.ts', from: "if (e instanceof ApprovalTimeout) throw new Error(e.message + ' Check your wallet before buying again.')", to: "if (e instanceof ApprovalTimeout) { releaseIntents(shelfStore, id, [q.outputMint], e.message); throw new Error(e.message + ' Check your wallet before buying again.') }", red: ['a single buy with a sign-and-send wallet that never answers'] },
  { name: 'a sale waits for its wallet for ever', file: B, from: 'withinApproval(wallet.signTransactions(txs))', to: 'wallet.signTransactions(txs)', red: ['a sale whose wallet answers after the time is over'] },
  { name: 'after a restart a signed leg is never sent again', file: O, edits: [{ from: "      await broadcast(store, chain, o.id, clock)\n      await Promise.all(\n        o.legs.filter(isIntent)", to: "      await Promise.all(\n        o.legs.filter(isIntent)" }, { from: 'if (round % 5 === 0) await push(', to: 'if (false) await push(' }], red: ['kill sweep, single buy paid in USDC, sign-only', 'kill sweep, single buy paid in SOL, sign-only', 'kill sweep, sale', 'kill sweep, Retry of a failed leg, sign-only'] },
  { name: 'a purchase found in the wallet history is not adopted', file: O, from: "  if (clear) {\n    if (isIntent(leg)) adoptSignatures", to: "  if (false) {\n    if (isIntent(leg)) adoptSignatures", red: ['kill sweep, single buy paid in USDC, sign-and-send', 'kill sweep, single buy paid in SOL, sign-and-send', 'kill sweep, Retry of a failed leg, sign-and-send'] },
  { name: 'a single buy is saved only after the wallet has answered', file: 'util/buy.ts', edits: [{ from: "    open()\n    let sig: Uint8Array | undefined", to: "    let sig: Uint8Array | undefined" }, { from: "    const signature = sig ? getBase58Decoder()", to: "    open()\n    const signature = sig ? getBase58Decoder()" }], red: ['kill sweep, single buy paid in USDC, sign-and-send', 'kill sweep, single buy paid in SOL, sign-and-send'] },
  { name: 'a SOL buy short by one lamport is allowed', file: V, from: 'if (sol < v.inAmount + fee)', to: 'if (sol + 1n < v.inAmount + fee)', red: ['a wallet one lamport short of the amount plus the network fee'] },
  { name: 'a SOL buy with exactly the sum is refused', file: V, from: 'if (sol < v.inAmount + fee)', to: 'if (sol <= v.inAmount + fee)', red: ['a wallet one lamport short of the amount plus the network fee'] },
  { name: 'a SOL buy forgets the network fee', file: V, from: 'if (sol < v.inAmount + fee)', to: 'if (sol < v.inAmount)', red: ['a wallet one lamport short of the amount plus the network fee'] },
  { name: 'retry review: a review of another basket buys', file: B, from: 'if (!quoted || quoted.orderId !== orderId) throw', to: 'if (!quoted) throw', red: ['no review, a review of another basket'] },
  { name: 'retry review: a stale review buys', file: B, from: "if (!(Date.now() - quoted.at <= MAX_QUOTE_AGE_MS)) throw new BasketError('This review", to: "if (false) throw new BasketError('This review", red: ['a review 120 seconds old buys'] },
  { name: 'retry review: a review of exactly 120 seconds is stale', file: B, from: 'Date.now() - quoted.at <= MAX_QUOTE_AGE_MS)) throw new BasketError(\'This review', to: 'Date.now() - quoted.at < MAX_QUOTE_AGE_MS)) throw new BasketError(\'This review', red: ['a review 120 seconds old buys'] },
  { name: 'retry review: shares are held only to the old retry floor', file: B, from: "      MIN_OUT_PERCENT,\n      new Map(pairs.map", to: "      95n,\n      new Map(pairs.map", red: ['shares at 98% of the review'] },
  { name: 'retry review: shares are not held to the review at all', file: B, from: "new Map(pairs.map((p) => [p.q.assetId, p.q.outAmount]))", to: "new Map(pairs.map((p) => [p.q.assetId, '0']))", red: ['shares at 98% of the review'] },
  { name: 'retry review: a rise in fees over the review is not checked', file: B, from: 'if (feesRoseOver(reviewed.reduce(', to: 'if (false && feesRoseOver(reviewed.reduce(', red: ['fees plus rent a fifth above the review'] },
  { name: 'retry review: the review rent is left out of the fee check', file: B, from: 's + q.feeLamports + q.rentLamports, 0)', to: 's + q.feeLamports, 0)', red: ['fees plus rent a fifth above the review'] },
  { name: 'retry review: a leg that was not reviewed is bought with another leg review', file: B, from: 'return q ? [{ l, q }] : []', to: 'return [{ l, q: q ?? quoted.legs[0] }]', red: ['a leg that was not in the review is not bought'] },
  { name: 'retry review: the review refuses a price that moved since the first attempt', file: B, from: "MIN_OUT_PERCENT, new Map(), refs)\n  if (!built.length)", to: "MIN_OUT_PERCENT, new Map(open.map((l) => [l.assetId, l.outAmount])), refs)\n  if (!built.length)", red: ['retry review shows today'] },
  { name: 'retry review: the review refuses fees that rose since the first attempt', file: B, from: "  const legs: QuotedLeg[] = built.map((p) => {\n    const shares = sharesFromRaw(rawUiAmount(p.outAmount, p.spec.decimals), p.spec.multiplier)\n    if (shares === null) throw new BasketError('The share size of ' + p.spec.name", to: "  if (feesRoseOver(open.reduce((s, l) => s + (l.feeLamports ?? NaN) + (l.rentLamports ?? NaN), 0), lamportsFor(built))) throw new FeeRise('x')\n  const legs: QuotedLeg[] = built.map((p) => {\n    const shares = sharesFromRaw(rawUiAmount(p.outAmount, p.spec.decimals), p.spec.multiplier)\n    if (shares === null) throw new BasketError('The share size of ' + p.spec.name", red: ['the review of a Retry shows the higher fees'] },
]

function run(mutation) {
  const env = { ...globalThis.process.env }
  if (mutation) env.BASKET_MUTATION = JSON.stringify(mutation)
  const r = spawnSync('node', ['--import', HOOK, '--test', '--test-timeout=60000', '--test-reporter=tap', ...FILES], { cwd: repo, env, encoding: 'utf8', maxBuffer: 1 << 26 })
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
  if (globalThis.process.env.MUTATE_NAMES) console.log(fresh.map((n) => '      ' + n.slice(0, 150)).join('\n'))
  if (!m.red.length || !fresh.length) { console.log('NO EXPECTATION  ' + m.name + '  -> ' + fresh.length + ' new red'); bad++; continue }
  const missed = m.red.filter((needle) => !fresh.some((n) => n.includes(needle)))
  if (missed.length) bad++
  console.log((missed.length ? 'SURVIVED    ' : 'killed      ') + m.name + '  -> ' + fresh.length + ' new red' + (missed.length ? '  expected but green: ' + missed.join(' | ') : ''))
}
globalThis.process.exitCode = bad ? 1 : 0
