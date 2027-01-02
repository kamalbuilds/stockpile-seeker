// What the installed app is told about itself: where Jupiter is, and whether this version can still trade.

// Jupiter switches off every /swap/v1 endpoint on this day (https://developers.jup.ag/docs/swap/v1/index.md, read 2027-01-02).
export const V1_ENDS = Date.UTC(2027, 2, 1)
// The first version that trades on Swap API V2. Every version before it asks for /swap/v1 and sends no version of its own.
export const FIRST_V2_APP = '0.5.0'

// The app accepts only these hosts, compiled into it (src/features/shelf/data-access/app-config.ts). A test keeps the two lists equal.
export const JUPITER_HOSTS = ['api.jup.ag']
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/

export function olderThan(version, than) {
  const [a, b] = [version, than].map((v) => v.split('.').map(Number))
  const i = a.findIndex((n, k) => n !== b[k])
  return i >= 0 && a[i] < b[i]
}

// JUPITER_HOST, JUPITER_API_VERSION and MIN_APP_VERSION move every installed app at the next deploy. A value that is not allowed is ignored.
export function appConfig(now = Date.now(), env = process.env) {
  const version = Number(env.JUPITER_API_VERSION)
  const floor = now >= V1_ENDS ? FIRST_V2_APP : '0.0.0'
  return {
    jupiter: {
      host: JUPITER_HOSTS.includes(env.JUPITER_HOST) ? env.JUPITER_HOST : JUPITER_HOSTS[0],
      version: Number.isInteger(version) && version >= 2 && version <= 9 ? version : 2,
    },
    // MIN_APP_VERSION can only raise it: no setting brings back a version whose Jupiter is gone.
    minVersion: VERSION.test(env.MIN_APP_VERSION ?? '') && !olderThan(env.MIN_APP_VERSION, floor) ? env.MIN_APP_VERSION : floor,
  }
}

// The version the app sends with every buying question. None at all is a version from before it was sent.
export const versionOf = (req) => (VERSION.test(String(req.query?.app ?? '')) ? String(req.query.app) : '0.0.0')
export const asksV1 = (req) => olderThan(versionOf(req), FIRST_V2_APP)
export const outdated = (req) => olderThan(versionOf(req), appConfig().minVersion)

// Shown word for word by the installed versions that have no update screen.
// It names the page without https://, because those versions hide any sentence that holds a full link.
export const UPDATE =
  'This version of Stockpile can no longer buy or sell. Get the new one at github.com/kamalbuilds/stockpile-seeker/releases. What you hold is safe in your wallet.'
// v0.4.0 asks Jupiter itself when it sells, so the only words of ours on its sale screen are the name of the company. From V1_ENDS the name carries the news.
export const SELLER_NOTE = ' (update Stockpile to trade)'
