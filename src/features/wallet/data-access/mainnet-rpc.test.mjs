import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, SolanaError } from '@solana/kit'

import { waitOutBusyNode } from './mainnet-rpc.ts'

const http = (statusCode) => new SolanaError(SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, { statusCode, message: '', headers: new Headers() })

// A node that refuses `times` times with `status`, then answers.
function node(times, status = 429) {
  let asked = 0
  const send = async () => {
    if (asked++ < times) throw http(status)
    return 'answer'
  }
  return { send, asked: () => asked }
}

test('a busy node is asked again until it answers, and a few refusals are given up on', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const run = async (n, signal) => {
    const p = waitOutBusyNode(n.send)({ payload: {}, signal }).then(
      (v) => v,
      (e) => e.context.statusCode,
    )
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setImmediate(resolve))
      t.mock.timers.tick(4_500)
    }
    return p
  }
  const two = node(2)
  assert.deepEqual([await run(two), two.asked()], ['answer', 3])
  const always = node(99)
  assert.deepEqual([await run(always), always.asked()], [429, 4])
  const broken = node(1, 500)
  assert.deepEqual([await run(broken), broken.asked()], [500, 1])
  const late = node(1)
  assert.deepEqual([await run(late, AbortSignal.abort()), late.asked()], [429, 1])
})
