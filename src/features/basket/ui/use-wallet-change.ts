import { useState } from 'react'

// A message about one wallet must not outlive it. Runs reset in the render that first sees a different wallet address.
export function useWalletChange(address: string | undefined, reset: () => void) {
  const [seen, setSeen] = useState(address)
  if (seen !== address) {
    setSeen(address)
    reset()
  }
}
