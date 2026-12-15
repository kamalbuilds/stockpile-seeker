import Ionicons from '@expo/vector-icons/Ionicons'
import { useQuery } from '@tanstack/react-query'
import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera'
import { router, useIsFocused } from 'expo-router'
import { Button } from 'heroui-native/button'
import { Card } from 'heroui-native/card'
import { Input } from 'heroui-native/input'
import { useRef, useState } from 'react'
import { ActivityIndicator, Image, Pressable, Text, View } from 'react-native'

import { shelfApi, type Company, type Lookup } from '@/features/shelf/data-access/shelf-api'
import { Discover } from '@/features/shelf/ui/discover'
import { addToShelf } from '@/features/shelf/data-access/shelf-store'
import { CoinGeckoAttribution } from '@/features/shelf/ui/coingecko-attribution'
import { ShellUiPage } from '@/features/shell/ui/shell-ui-page'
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
  const [q, setQ] = useState('')
  const search = useQuery({
    enabled: q.trim().length > 1,
    queryFn: () => shelfApi.search(q.trim()),
    queryKey: ['search', q.trim()],
  })

  async function resolve(code: string) {
    if (lastCode.current === code && scan.status !== 'error') return
    lastCode.current = code
    setScan({ status: 'loading', code })
    try {
      const result = await shelfApi.lookup(code)
      setScan({ status: 'done', result })
      if (result.company?.onSolana) await openCompany(result.company, result)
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
    router.push({ params: { id: company.id }, pathname: '/asset/[id]' })
  }

  function onBarcode(e: BarcodeScanningResult) {
    const code = e.data.replace(/\D/g, '')
    if (code.length >= 8 && code.length <= 14) void resolve(code)
  }

  return (
    <ShellUiPage>
      <View className="h-80 overflow-hidden rounded-3xl bg-neutral-900">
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
            <Ionicons color="#FAFAFA" name="barcode-outline" size={48} />
            <Text className="text-center text-base text-white">
              Point your camera at any barcode in your kitchen, bathroom or desk drawer.
            </Text>
            <Button onPress={() => void requestPermission()}>Allow camera</Button>
          </View>
        )}
        <View pointerEvents="none" className="absolute inset-x-10 top-1/3 h-24 rounded-2xl border-2 border-white/70" />
        <View pointerEvents="none" className="absolute bottom-3 left-0 right-0 items-center">
          <Text className="rounded-full bg-black/60 px-3 py-1 text-xs text-white">
            {scan.status === 'loading' ? `Looking up ${scan.code}` : 'Scan a product barcode'}
          </Text>
        </View>
      </View>

      <ScanResult
        scan={scan}
        onRetry={() => {
          lastCode.current = null
          setScan({ status: 'idle' })
        }}
      />

      <View className="gap-2">
        <Text className="text-sm font-semibold uppercase tracking-wider text-neutral-500">No barcode handy</Text>
        <View className="flex-row flex-wrap gap-2">
          {SAMPLE_CODES.map((s) => (
            <Pressable
              key={s.code}
              className="rounded-full border border-neutral-300 px-3 py-2 dark:border-neutral-700"
              onPress={() => {
                lastCode.current = null
                void resolve(s.code)
              }}
            >
              <Text className="text-sm text-neutral-800 dark:text-neutral-200">{s.label}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      <View className="gap-2">
        <Input
          autoCapitalize="none"
          onChangeText={setQ}
          placeholder="Or type a brand: Tide, Xbox, KFC, ChatGPT"
          value={q}
        />
        {search.data?.results.map((c) => (
          <Pressable
            key={c.id}
            className="flex-row items-center justify-between rounded-2xl bg-neutral-100 px-4 py-3 dark:bg-neutral-900"
            onPress={() => void openCompany(c)}
          >
            <View className="flex-1">
              <Text className="text-base font-semibold text-neutral-900 dark:text-white">{c.name}</Text>
              <Text className="text-xs text-neutral-500" numberOfLines={1}>
                {c.brands.slice(0, 5).join(' · ')}
              </Text>
            </View>
            <Text className="text-xs text-neutral-500">{c.onSolana ? c.issuers.join(' · ') : 'Not on Solana yet'}</Text>
          </Pressable>
        ))}
      </View>
      <Discover />
      <CoinGeckoAttribution what="Tokenized stock data" />
    </ShellUiPage>
  )
}

function ScanResult({ scan, onRetry }: { scan: ScanState; onRetry: () => void }) {
  if (scan.status === 'idle') return null
  if (scan.status === 'loading') return <ActivityIndicator />
  if (scan.status === 'error') {
    return (
      <Card className="p-4">
        <Card.Title>Lookup failed</Card.Title>
        <Card.Description>{scan.message}</Card.Description>
        <Button className="mt-3" variant="outline" onPress={onRetry}>
          Scan again
        </Button>
      </Card>
    )
  }
  const { product, company, code } = scan.result
  return (
    <Card className="flex-row items-center gap-3 p-4">
      {product?.image ? (
        <Image source={{ uri: product.image }} style={{ width: 56, height: 56, borderRadius: 12 }} />
      ) : null}
      <View className="flex-1 gap-1">
        <Text className="text-base font-semibold text-neutral-900 dark:text-white">
          {product?.name || product?.brand || `Barcode ${code}`}
        </Text>
        <Text className="text-sm text-neutral-500">
          {!product
            ? 'No product database knows this barcode yet. Try typing the brand below.'
            : company
              ? company.onSolana
                ? `Made by ${company.name}. Opening its stock.`
                : `Made by ${company.name}, which has no tokenized stock on Solana yet.`
              : `${product.brand ?? 'This brand'} isn't linked to a tokenized company yet.`}
        </Text>
      </View>
      <Pressable accessibilityLabel="Scan again" onPress={onRetry}>
        <Ionicons color="#9CA3AF" name="refresh" size={20} />
      </Pressable>
    </Card>
  )
}
