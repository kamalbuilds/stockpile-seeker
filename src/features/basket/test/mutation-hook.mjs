// BASKET_MUTATION ({name, file, from, to} or {name, file, edits: [{from, to}]}) rewrites source lines in memory as the module loads, so a test can be
// proven able to fail while the files on disk stay as they are. A mutation that matches nothing, or twice, stops the run.
import { Buffer } from 'node:buffer'
import { registerHooks } from 'node:module'

const mutation = process.env.BASKET_MUTATION ? JSON.parse(process.env.BASKET_MUTATION) : null
let applied = false

if (mutation) {
  registerHooks({
    load(url, ctx, next) {
      const out = next(url, ctx)
      if (!new URL(url).pathname.endsWith('/' + mutation.file)) return out
      let source = Buffer.from(out.source).toString('utf8')
      for (const { from, to } of mutation.edits ?? [mutation]) {
        if (source.split(from).length !== 2) throw new Error('MUTATION-NO-MATCH ' + mutation.file + ': ' + from)
        source = source.replace(from, () => to)
      }
      if (!applied) console.log('MUTATION-APPLIED ' + mutation.name)
      applied = true
      return { ...out, source }
    },
  })
}
