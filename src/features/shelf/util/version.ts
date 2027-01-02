// The version in app.json, kept the same by a test. Our service reads it to know what this app can do.
export const APP_VERSION = '0.5.0'

// Compares x.y.z by number. Anything that is not x.y.z is never older and never newer.
export function olderThan(version: string, than: unknown): boolean {
  const parts = (v: unknown) => (typeof v === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(v) ? v.split('.').map(Number) : null)
  const [a, b] = [parts(version), parts(than)]
  if (!a || !b) return false
  const i = a.findIndex((n, k) => n !== b[k])
  return i >= 0 && a[i] < b[i]
}
