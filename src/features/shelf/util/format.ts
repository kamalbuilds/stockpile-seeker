export function usd(n: number | null | undefined, digits?: number) {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a'
  const d = digits ?? (Math.abs(n) >= 1000 ? 0 : 2)
  return '$' + n.toLocaleString('en-US', { maximumFractionDigits: d, minimumFractionDigits: d })
}

export function compactUsd(n: number) {
  if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`
  if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}K`
  return `$${n.toFixed(0)}`
}

export function pct(n: number | null | undefined, digits = 2) {
  if (n === null || n === undefined || !Number.isFinite(n)) return 'n/a'
  // A move that rounds to nothing has no sign: never "-0.00%".
  const v = Number(n.toFixed(digits)) || 0
  return `${v > 0 ? '+' : ''}${v.toFixed(digits)}%`
}

export function closeLabel(ms: number) {
  return new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: '2-digit' }).format(new Date(ms)) + ' ET'
}

export function timeAgo(ms: number) {
  const s = Math.max(1, Math.round((Date.now() - ms) / 1000))
  if (s < 60) return `${s}s ago`
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}
