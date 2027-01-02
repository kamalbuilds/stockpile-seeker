import {
  createDefaultRpcTransport,
  createSolanaRpcFromTransport,
  isSolanaError,
  SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR,
  type RpcTransport,
} from '@solana/kit'

// The public node refuses a burst with HTTP 429 and lifts it within seconds, and a basket review is a burst.
// A refused request was never run, so asking again is safe, sends included. The waits fit inside the callers' 10 s limit.
const BUSY_WAITS_MS = [1_000, 2_500, 4_500]

export function waitOutBusyNode(send: RpcTransport): RpcTransport {
  return (async (config) => {
    for (let n = 0; ; n++) {
      try {
        return await send(config)
      } catch (e) {
        const busy = isSolanaError(e, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) && e.context.statusCode === 429
        if (!busy || n === BUSY_WAITS_MS.length) throw e
        await new Promise((resolve) => setTimeout(resolve, BUSY_WAITS_MS[n]))
        if (config.signal?.aborted) throw e
      }
    }
  }) as RpcTransport
}

// .skr domains and Seeker Genesis Tokens live on mainnet no matter which cluster the app targets.
export const mainnetRpc = createSolanaRpcFromTransport(
  waitOutBusyNode(createDefaultRpcTransport({ url: 'https://api.mainnet-beta.solana.com' })),
)
