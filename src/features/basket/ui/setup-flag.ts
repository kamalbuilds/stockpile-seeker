import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { createMMKV } from 'react-native-mmkv'

const storage = createMMKV({ id: 'basket-ui' })
const KEY = 'setupDone'
const $done = atom(storage.getBoolean(KEY) ?? false)

export const useSetupDone = () => useStore($done)

export function finishSetup() {
  storage.set(KEY, true)
  $done.set(true)
}
