import assert from 'node:assert/strict'
import test from 'node:test'

const { wrapMain, wrapRow } = await import('./wrap-row.ts')

test('a wrapping row keeps its text column from shrinking, or Yoga never breaks the line', () => {
  assert.equal(wrapRow.flexWrap, 'wrap')
  assert.equal(wrapMain.flexShrink, 0)
  assert.equal(wrapMain.maxWidth, '100%')
})
