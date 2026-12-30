import assert from 'node:assert/strict'
import { test } from 'node:test'

import { createClusterStore } from './cluster-store.ts'

const cacheOf = (saved) => ({ get: () => saved, set() {}, clear() {} })

test('a state saved by v0.3.0 on devnet opens on mainnet', () => {
  const saved = {
    clusterId: 'solana:devnet',
    clusters: [
      { id: 'solana:devnet', url: 'https://api.devnet.solana.com' },
      { id: 'solana:mainnet', url: 'https://api.mainnet-beta.solana.com' },
    ],
  }
  const store = createClusterStore({ cache: cacheOf(saved) })
  assert.equal(store.$clusterId.get(), 'solana:mainnet')
  assert.equal(store.$cluster.get().id, 'solana:mainnet')
})

test('every saved shape lands on mainnet: testnet, localhost, a bare string, nothing, a blank mainnet address', () => {
  for (const saved of [
    { clusterId: 'solana:testnet' },
    { clusterId: 'solana:localnet', clusters: [{ id: 'solana:localnet', url: 'http://127.0.0.1:8899' }] },
    'solana:devnet',
    undefined,
    { clusterId: 'solana:devnet', clusters: [{ id: 'solana:mainnet', url: '  ' }] },
  ]) {
    const store = createClusterStore({ cache: cacheOf(saved) })
    assert.equal(store.$clusterId.get(), 'solana:mainnet', JSON.stringify(saved))
  }
})
