// SELL_MUTATION ({file, from, to}) rewrites one source line in memory as a module loads, so a test can be shown to fail while the files on disk stay as they are.
// A mutation that matches nothing, or twice, stops the run.
import { Buffer } from 'node:buffer'
import { registerHooks } from 'node:module'

const mutation = process.env.SELL_MUTATION ? JSON.parse(process.env.SELL_MUTATION) : null
if (mutation) {
  registerHooks({
    load(url, ctx, next) {
      const out = next(url, ctx)
      if (!new URL(url).pathname.endsWith('/' + mutation.file)) return out
      const source = Buffer.from(out.source).toString('utf8')
      if (source.split(mutation.from).length !== 2) throw new Error('MUTATION-NO-MATCH ' + mutation.file + ': ' + mutation.from)
      return { ...out, source: source.replace(mutation.from, () => mutation.to) }
    },
  })
}
