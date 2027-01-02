import Ionicons from '@expo/vector-icons/Ionicons'
import { useQuery } from '@tanstack/react-query'
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera'
import { router, useFocusEffect, useIsFocused } from 'expo-router'
import { useCallback, useRef, useState } from 'react'
import { ActivityIndicator, Image, Pressable, Text, TextInput, View } from 'react-native'

import { shelfApi, type Company, type Lookup } from '@/features/shelf/data-access/shelf-api'
import { addEntry, useSpend } from '@/features/basket/data-access/spend-store'
import { AmountForm } from '@/features/basket/ui/amount-form'
import { Chip, InkButton, LineButton, Notice } from '@/features/basket/ui/buttons'
import { useDraft } from '@/features/basket/ui/draft'
import { Label, Mono, MONO, Receipt, usePaper } from '@/features/basket/ui/paper'
import { spendMoney } from '@/features/basket/ui/money'
import { displayName } from '@/features/basket/ui/names'
import { Discover } from '@/features/shelf/ui/discover'
import { addToShelf } from '@/features/shelf/data-access/shelf-store'
import { CoinGeckoAttribution } from '@/features/shelf/ui/coingecko-attribution'
import { ShareCard } from '@/features/share/ui/share-card'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'
import { wrapMain, wrapRow, wrapSide } from '@/features/shell/ui/wrap-row'
import { track } from '@/features/usage/data-access/usage-store'
import { formatError } from '@/features/wallet/util/format-error'

// Real retail barcodes, resolved live through Open Food Facts like a camera scan.
const SAMPLE_CODES = [
  { code: '5449000000996', label: 'Coca-Cola' },
  { code: '028400090896', label: 'Doritos' },
  { code: '7622202318078', label: 'Cadbury 5 Star' },
  { code: '4987176115065', label: 'Tide' },
  { code: '0016000435094', label: 'Cheerios' },
]

type ScanState =
  | { status: 'idle' }
  | { status: 'loading'; code: string }
  | { status: 'done'; result: Lookup }
  | { status: 'error'; message: string }

export function ShelfFeatureScan() {
  const [permission, requestPermission] = useCameraPermissions()
  const focused = useIsFocused()
  const [scan, setScan] = useState<ScanState>({ status: 'idle' })
  const lastCode = useRef<string | null>(null)
  const p = usePaper()
  const [q, setQ] = useDraft('scan-search')
  const search = useQuery({
    enabled: q.trim().length > 1,
    queryFn: () => shelfApi.search(q.trim()),
    queryKey: ['search', q.trim()],
  })

  // A failed lookup belongs to the moment it happened: leaving the tab clears it.
  useFocusEffect(
    useCallback(
      () => () => {
        lastCode.current = null
        setScan((s) => (s.status === 'error' ? { status: 'idle' } : s))
      },
      [],
    ),
  )

  async function resolve(code: string, camera = false) {
    if (lastCode.current === code && scan.status !== 'error') return
    lastCode.current = code
    setScan({ status: 'loading', code })
    try {
      const result = await shelfApi.lookup(code)
      setScan({ status: 'done', result })
      if (camera) track('first_scan')
    } catch (e) {
      setScan({ status: 'error', message: formatError(e) })
    }
  }

  async function openCompany(company: Company, from?: Lookup) {
    const { prices } = await shelfApi
      .prices([company.id])
      .catch(() => ({ prices: {} as Record<string, number | null> }))
    if (from) {
      addToShelf({
        assetId: company.id,
        brand: from.product?.brand ?? null,
        code: from.code,
        company: company.name,
        image: from.product?.image ?? null,
        priceAtScan: prices[company.id] ?? null,
        product: from.product?.name ?? null,
        symbol: company.symbol.toUpperCase(),
      })
    }
    router.push({ params: { id: company.id }, pathname: '/scan/asset/[id]' })
  }

  function onBarcode(e: BarcodeScanningResult) {
    const code = e.data.replace(/\D/g, '')
    if (code.length >= 8 && code.length <= 14) void resolve(code, true)
  }

  return (
    <ShellUiPage>
      <View className="h-72 overflow-hidden rounded-2xl" style={{ backgroundColor: p.ink }}>
        {permission?.granted ? (
          focused ? (
            <CameraView
              barcodeScannerSettings={{ barcodeTypes: ['ean13', 'ean8', 'upc_a', 'upc_e'] }}
              facing="back"
              onBarcodeScanned={scan.status === 'loading' ? undefined : onBarcode}
              style={{ flex: 1 }}
            />
          ) : null
        ) : (
          <View className="flex-1 items-center justify-center gap-4 p-6">
            <Ionicons color={p.paper} name="barcode-outline" size={48} />
            <Mono style={{ color: p.paper, fontSize: 15, lineHeight: 22, textAlign: 'center' }}>
              Point your camera at a barcode on something you already buy.
            </Mono>
            <Pressable
              accessibilityLabel="Allow camera"
              accessibilityRole="button"
              onPress={() => void requestPermission()}
              style={{ alignItems: 'center', backgroundColor: p.paper, borderRadius: 12, justifyContent: 'center', minHeight: 48, paddingHorizontal: 20 }}
            >
              <Mono style={{ color: p.ink, fontSize: 15, fontWeight: '800' }}>Allow camera</Mono>
            </Pressable>
          </View>
        )}
        {permission?.granted ? (
          <>
            <View pointerEvents="none" className="absolute inset-x-10 top-1/3 h-24 rounded-xl border-2" style={{ borderColor: '#F2B91B' }} />
            <View pointerEvents="none" className="absolute bottom-3 left-0 right-0 items-center">
              <Text className="rounded-full bg-black/60 px-3 py-1 text-xs text-white" style={{ fontFamily: MONO }}>
                {scan.status === 'loading' ? `Looking up ${scan.code}` : 'Scan a product barcode'}
              </Text>
            </View>
          </>
        ) : null}
      </View>

      <ScanResult
        key={scan.status === 'done' ? scan.result.code : scan.status}
        scan={scan}
        onOpen={(company, from) => void openCompany(company, from)}
        onRetry={() => {
          lastCode.current = null
          setScan({ status: 'idle' })
        }}
      />

      <View className="gap-2">
        <Label>No barcode handy</Label>
        <View className="flex-row flex-wrap gap-2">
          {SAMPLE_CODES.map((s) => (
            <Chip
              key={s.code}
              label={s.label}
              on={false}
              onPress={() => {
                lastCode.current = null
                void resolve(s.code)
              }}
            />
          ))}
        </View>
      </View>

      <View className="gap-2">
        <TextInput
          accessibilityLabel="Type a brand"
          autoCapitalize="none"
          autoCorrect={false}
          onChangeText={setQ}
          placeholder="Or type a brand"
          placeholderTextColor={p.mute}
          style={{ borderColor: p.rule, borderRadius: 10, borderWidth: 1, color: p.ink, fontFamily: MONO, fontSize: 16, minHeight: 48, paddingHorizontal: 12 }}
          value={q}
        />
        {search.data?.results.map((c) => (
          <Pressable
            key={c.id}
            className="rounded-2xl border border-border bg-surface px-4 py-3"
            onPress={() => void openCompany(c)}
            style={wrapRow}
          >
            <View style={wrapMain}>
              <Text className="text-base font-semibold text-foreground">{c.name}</Text>
              <Text className="text-xs text-muted" numberOfLines={1}>
                {c.brands.slice(0, 5).join(' · ')}
              </Text>
            </View>
            <Text className="text-xs text-muted" style={wrapSide}>{c.onSolana ? c.issuers.join(' · ') : 'Not on Solana yet'}</Text>
          </Pressable>
        ))}
      </View>
      <Discover />
      <CoinGeckoAttribution what="Tokenized stock data" />
    </ShellUiPage>
  )
}

function ScanResult({ scan, onRetry, onOpen }: { scan: ScanState; onRetry: () => void; onOpen: (company: Company, from: Lookup) => void }) {
  const spend = useSpend()
  const p = usePaper()
  const [asking, setAsking] = useState(false)
  const [saved, setSaved] = useState<string | null>(null)
  if (scan.status === 'idle') return null
  if (scan.status === 'loading') return <ActivityIndicator color={p.ink} />
  if (scan.status === 'error') {
    return (
      <View style={{ gap: 12 }}>
        <Notice title="Lookup failed" tone="warn">
          {scan.message}
        </Notice>
        <LineButton label="Scan again" onPress={onRetry} />
      </View>
    )
  }
  const { product, company, code } = scan.result
  const name = company?.name ?? product?.name ?? product?.brand ?? `Barcode ${code}`
  const { currency } = spend
  return (
    <Receipt>
      <View className="flex-row items-center gap-3">
        {product?.image ? (
          <Image source={{ uri: product.image }} style={{ width: 56, height: 56, borderRadius: 12 }} />
        ) : null}
        <View className="flex-1 gap-1">
          <Mono style={{ fontSize: 16, fontWeight: '700' }}>{product?.name || product?.brand || `Barcode ${code}`}</Mono>
          <Mono style={{ color: p.mute, fontSize: 13, lineHeight: 19 }}>
            {!product
              ? 'No product database knows this barcode yet. Try typing the brand below.'
              : company
                ? company.onSolana
                  ? `Made by ${company.name}.`
                  : `Made by ${company.name}, which has no tokenized stock on Solana yet. It counts toward your index share.`
                : `${product.brand ?? 'This brand'} isn't linked to a tokenized company yet. It counts toward your index share.`}
          </Mono>
        </View>
        <Pressable accessibilityLabel="Scan again" accessibilityRole="button" className="min-h-11 min-w-11 items-center justify-center" onPress={onRetry}>
          <Ionicons color={p.mute} importantForAccessibility="no" name="refresh" size={20} />
        </Pressable>
      </View>
      {saved ? (
        <Notice title="Added" tone="good">{`${saved} added to this Friday's basket.`}</Notice>
      ) : asking && currency ? (
        <AmountForm
          action="Add"
          cadences={['once']}
          currency={currency}
          draftKey={`scan:${code}`}
          onCancel={() => setAsking(false)}
          onSave={(cents) => {
            addEntry({ amountCents: cents, assetId: company?.id ?? null, image: product?.image ?? null, name })
            setSaved(spendMoney(cents, currency) + ' at ' + name)
            setAsking(false)
          }}
          title={`How much did you spend on ${name}?`}
        />
      ) : currency ? (
        <InkButton label="I bought this" onPress={() => setAsking(true)} hint={`Record a purchase from ${name}`} />
      ) : (
        <InkButton label="Set up your basket to record this" onPress={() => router.push('/basket')} />
      )}
      {company?.onSolana ? <LineButton label={`Open ${company.name} stock`} onPress={() => onOpen(company, scan.result)} /> : null}
      {company?.onSolana ? <ShareCard companies={[{ id: company.id, name: displayName(company.id, company.name) }]} kind="scan" /> : null}
    </Receipt>
  )
}
