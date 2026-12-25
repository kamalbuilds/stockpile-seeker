import { useState } from 'react'

// A message about one wallet must not outlive it. Runs reset in the render that first sees a different wallet address, with the address it had.
export function useWalletChange(address: string | undefined, reset: (from: string | undefined) => void) {
  const [seen, setSeen] = useState(address)
  if (seen !== address) {
    setSeen(address)
    reset(seen)
  }
}
