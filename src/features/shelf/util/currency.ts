import { getLocales } from 'expo-localization'

// The phone's own currency, or null when it is already USD (nothing to convert).
export function deviceCurrency(): string | null {
  const code = getLocales()[0]?.currencyCode
  return code && code !== 'USD' ? code : null
}

export function localMoney(usd: number, fx: { cur: string; rate: number } | null | undefined) {
  if (!fx || !Number.isFinite(usd)) return null
  const v = usd * fx.rate
  try {
    return new Intl.NumberFormat(getLocales()[0]?.languageTag, {
      style: 'currency',
      currency: fx.cur,
      maximumFractionDigits: v >= 100 ? 0 : 2,
    }).format(v)
  } catch {
    return `${fx.cur} ${v.toFixed(2)}`
  }
}
