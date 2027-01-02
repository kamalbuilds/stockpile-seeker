import { useRef, useState } from 'react'
import { useWindowDimensions, View } from 'react-native'
import Share from 'react-native-share'
import { SvgXml } from 'react-native-svg'
import type Svg from 'react-native-svg'

import { InkButton, LineButton, Notice } from '@/features/basket/ui/buttons'
import { SHELF_API_URL } from '@/features/shelf/data-access/shelf-api'
import { track } from '@/features/usage/data-access/usage-store'
import { formatError } from '@/features/wallet/util/format-error'

import { CARD_HEIGHT, CARD_WIDTH, shareCardSvg, shareMessage, shareUrl, type ShareCompany, type ShareKind } from '../util/share-card'

// The card is shown before it is sent, so the person sees exactly what leaves the phone.
export function ShareCard({ kind, companies }: { kind: ShareKind; companies: ShareCompany[] }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const svg = useRef<Svg>(null)
  const width = Math.min(CARD_WIDTH, useWindowDimensions().width - 64)

  async function send() {
    track('share_tapped')
    try {
      setBusy(true)
      setError(null)
      const png = await new Promise<string>((resolve, reject) => {
        if (!svg.current) return reject(new Error('The card is not on screen yet'))
        svg.current.toDataURL(resolve, { height: CARD_HEIGHT * 3, width: CARD_WIDTH * 3 })
      })
      await Share.open({
        failOnCancel: false,
        filename: 'stockpile-card',
        message: shareMessage(kind, companies, shareUrl(SHELF_API_URL, companies)),
        type: 'image/png',
        url: `data:image/png;base64,${png}`,
        useInternalStorage: true,
      })
    } catch (e) {
      setError(formatError(e))
    } finally {
      setBusy(false)
    }
  }

  if (!open) return <LineButton label={kind === 'basket' ? 'Share this basket' : 'Share this find'} onPress={() => setOpen(true)} />
  return (
    <View style={{ alignItems: 'center', gap: 10 }}>
      <View accessible accessibilityLabel={`Share card naming ${companies.map((c) => c.name).join(', ')}. It carries no amounts.`} accessibilityRole="image">
        <SvgXml override={{ height: (width * CARD_HEIGHT) / CARD_WIDTH, ref: svg, width }} xml={shareCardSvg(kind, companies)} />
      </View>
      {error ? <Notice title="Could not share" tone="warn">{error}</Notice> : null}
      <View style={{ alignSelf: 'stretch', gap: 10 }}>
        <InkButton busy={busy} label="Share" onPress={() => void send()} />
        <LineButton label="Close" onPress={() => setOpen(false)} />
      </View>
    </View>
  )
}
