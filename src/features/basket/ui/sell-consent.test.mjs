// A wallet that signs and sends cannot sell in the app: every screen that lets it buy waits for a tap first.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8')

test('basket, retry and single buy each show the warning and hold the button until it is accepted', () => {
  for (const [file, disabled] of [
    ['./open-basket.tsx', "(quoted.mode === 'signAndSend' && !sellAgreed)"],
    ['./order-receipt.tsx', "(reviewed.mode === 'signAndSend' && !sellAgreed)"],
    ['../../shelf/ui/buy-panel.tsx', '(sendsItself && !sellAgreed)'],
  ]) {
    const screen = read(file)
    assert.ok(screen.includes(disabled), file)
    assert.match(screen, /<SellConsent agreed=\{sellAgreed\}/, file)
  }
})
