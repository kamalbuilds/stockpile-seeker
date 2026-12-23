import { address } from '@solana/kit'

import { rawUiAmount } from '@/features/shelf/util/shares'
import { mainnetRpc } from '@/features/wallet/data-access/mainnet-rpc'

const PROGRAMS = ['TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA', 'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb']

// Token balances straight from the chain, both SPL token programs (tokenized stocks live on Token-2022 as often as on the classic program).
// Raw balances: amount / 10^decimals. RPC uiAmount is not used because Token-2022 scaled-amount mints may report it already scaled.
export async function tokenBalances(owner: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {}
  for (const programId of PROGRAMS) {
    const res = await mainnetRpc
      .getTokenAccountsByOwner(address(owner), { programId: address(programId) }, { encoding: 'jsonParsed' })
      .send()
    for (const { account } of res.value) {
      const info = (
        account.data as unknown as {
          parsed: { info: { mint: string; tokenAmount: { amount: string; decimals: number } } }
        }
      ).parsed.info
      out[info.mint] = (out[info.mint] ?? 0) + rawUiAmount(info.tokenAmount.amount, info.tokenAmount.decimals)
    }
  }
  return out
}
