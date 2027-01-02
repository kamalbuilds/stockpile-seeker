import { Redirect } from 'expo-router'
import { useEffect } from 'react'

import { track } from '@/features/usage/data-access/usage-store'

// A shared link (https://shelf-api-rose.vercel.app/s) lands here. The app opens on the basket; the names in the link are only for the web page.
export default function SharedLink() {
  useEffect(() => track('link_opened'), [])
  return <Redirect href="/basket" />
}
