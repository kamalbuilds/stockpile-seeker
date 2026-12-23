// A sale reaches the wallet only through this order: proven, moved to a fresh blockhash, proven again on the final bytes, then signed.
// Any step that throws ends the sale before the next one runs.
export async function signOnlyProven<T, R>(steps: {
  check: () => Promise<T>
  freshen: (proven: T) => Promise<T>
  recheck: (fresh: T) => Promise<void>
  sign: (fresh: T) => Promise<R>
}): Promise<R> {
  const proven = await steps.check()
  const fresh = await steps.freshen(proven)
  await steps.recheck(fresh)
  return steps.sign(fresh)
}
