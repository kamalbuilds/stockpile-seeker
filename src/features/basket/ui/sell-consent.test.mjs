// A wallet that signs and sends cannot sell in the app: every screen that lets it buy warns and waits for a tap first.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { test } from 'node:test'

import { sellHeld, sellWarning, walletMode } from '../util/buy-gate.ts'

const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8')

test('which wallets are warned, and when their button waits', () => {
  assert.deepEqual(
    [walletMode(true, 'sign'), walletMode(true, 'signAndSend'), walletMode(false, 'sign'), walletMode(false, 'none')],
    ['sign', 'signAndSend', 'signAndSend', 'signAndSend'],
  )
  assert.match(sellWarning('signAndSend').body, /to sell you will need/)
  for (const mode of ['sign', null, undefined]) assert.equal(sellWarning(mode), null)
  assert.deepEqual([sellHeld('signAndSend', false), sellHeld('signAndSend', true), sellHeld('sign', false)], [true, false, false])
})

test('basket, retry and single buy pass the wallet mode to the warning and to the button', () => {
  // Nothing is rendered only when there is no warning: one guard, then the notice.
  assert.match(read('./sell-consent.tsx'), /\n  if \(!warning\) return null\n  return \(\n/)
  assert.match(read('./sell-consent.tsx'), /const warning = sellWarning\(mode\)[\s\S]*\{warning\.body\}[\s\S]*label="I understand"/)
  for (const [file, mode, held] of [
    ['./open-basket.tsx', 'mode={quoted?.mode}', 'sellHeld(quoted.mode, sellAgreed)'],
    ['./order-receipt.tsx', 'mode={look?.quote.mode}', 'sellHeld(reviewed.mode, sellAgreed)'],
    ['../../shelf/ui/buy-panel.tsx', "mode={st.s === 'quoted' ? mode : null}", 'sellHeld(mode, sellAgreed)'],
  ]) {
    const screen = read(file)
    assert.ok(screen.includes(`<SellConsent agreed={sellAgreed} ${mode}`), file)
    assert.ok(screen.includes(held), file)
  }
  assert.match(read('../../shelf/ui/buy-panel.tsx'), /setMode\(await singleBuyWallet\(wallet, account\.address\)\)/)
})
