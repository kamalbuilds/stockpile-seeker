import { atom } from 'nanostores'
import { createMMKV } from 'react-native-mmkv'

import { SHELF_API_URL } from '@/features/shelf/data-access/shelf-api'
import { APP_VERSION, olderThan } from '@/features/shelf/util/version'

// Our service may move the app between these hosts and API versions without a new install. It can never name a host that is not here.
export const JUPITER_HOSTS = ['api.jup.ag', 'lite-api.jup.ag']
const MIN_API = 2
const MAX_API = 9

export interface AppConfig {
  jupiter: string
  minVersion: string | null
}
export const BUILT_IN: AppConfig = { jupiter: 'https://api.jup.ag/swap/v2', minVersion: null }

// Each part is read on its own, and a part that is missing or not allowed is the built-in one.
// The address is put together here from a listed host and a whole number, so no text from the service becomes part of a URL.
export function readConfig(answer: unknown): AppConfig {
  const a = answer as { jupiter?: { host?: unknown; version?: unknown }; minVersion?: unknown } | null | undefined
  const host = JUPITER_HOSTS.find((h) => h === a?.jupiter?.host)
  const api = a?.jupiter?.version
  return {
    jupiter: host && typeof api === 'number' && Number.isInteger(api) && api >= MIN_API && api <= MAX_API ? `https://${host}/swap/v${api}` : BUILT_IN.jupiter,
    minVersion: typeof a?.minVersion === 'string' && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(a.minVersion) ? a.minVersion : null,
  }
}

const KEY = 'answer'
const storage = createMMKV({ id: 'app-config' })
// The last answer outlives the app and our service: a sale must still find Jupiter when the service is down. It is checked again on every read.
function saved(): AppConfig {
  try {
    return readConfig(JSON.parse(storage.getString(KEY) ?? 'null'))
  } catch {
    return BUILT_IN
  }
}

export const $config = atom<AppConfig>(saved())
export const updateNeeded = (c: AppConfig) => olderThan(APP_VERSION, c.minVersion)

const FRESH_MS = 5 * 60_000
const ASK_MS = 3_000
let askedAt = -Infinity

// Asks at most every five minutes and waits three seconds at most. No answer leaves the last one standing.
export async function loadConfig(): Promise<AppConfig> {
  const age = Date.now() - askedAt
  if (age >= 0 && age < FRESH_MS) return $config.get()
  askedAt = Date.now()
  try {
    const res = await fetch(SHELF_API_URL + '/api/app', { signal: AbortSignal.timeout(ASK_MS) })
    const body: unknown = res.ok ? await res.json() : null
    if (body && typeof body === 'object') {
      storage.set(KEY, JSON.stringify(body))
      $config.set(readConfig(body))
    }
  } catch {
    // The last answer stands.
  }
  return $config.get()
}
