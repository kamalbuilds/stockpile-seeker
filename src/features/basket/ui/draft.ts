import { useState } from 'react'
import { createMMKV } from 'react-native-mmkv'

const storage = createMMKV({ id: 'basket-drafts' })

// Text a person is typing or has pasted. It is kept on this phone until it is used or cleared, so an
// activity recreate or a killed process never loses it.
export function useDraft(key: string): [string, (text: string) => void, () => void] {
  const [text, setText] = useState(() => storage.getString(key) ?? '')
  const set = (next: string) => {
    if (next) storage.set(key, next)
    else storage.remove(key)
    setText(next)
  }
  return [text, set, () => set('')]
}
