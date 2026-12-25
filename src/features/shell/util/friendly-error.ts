export const NO_CONNECTION = 'No connection. Check your network and try again.'
export const NO_WALLET = 'No wallet app found on this phone. Install one, then connect.'
export const CLOSED_WALLET = 'You closed the wallet before approving. Nothing was sent.'
export const GENERIC = 'Something went wrong. Try again.'
export const WALLET_SLOW = 'Your wallet did not answer in time.'
export const NETWORK_REFUSED = 'The network did not accept this transaction.'
export const READ_FAILED = 'Could not read the network right now. It is checked again.'
export const CONNECTION_REFUSED = 'Your wallet did not allow the connection. Nothing was sent.'

const SLOW = /TimeoutException|Timed out waiting for response/i
const REFUSED = /Solana error #|@solana\/errors decode/i
const DENIED = /authorization request failed/i
const OFFLINE = /UnknownHost|Unable to resolve host|Network request failed|fetch failed|Failed to fetch|timed out|timeout|ECONN|ENOTFOUND|SocketException|Software caused connection abort|Network is unreachable/i
const CLOSED = /CancellationException|association cancelled|ASSOCIATION_CANCELLED|cancelled by user|user (rejected|declined|denied)/i
const NOT_INSTALLED = /no installed wallet|ERROR_WALLET_NOT_FOUND/i
const TECHNICAL = /exception|\bjava\b|\bkotlin|\bandroid\.|https?:\/\/|\.app\b|\b[A-Za-z]*Error\b|\berror:|\bundefined\b|\bnull\b|0x[0-9a-f]+|[{}]|-\d{3,}\b/i

function messageOf(e: unknown): string {
  if (e instanceof Error) return e.message
  if (e && typeof e === 'object' && 'message' in e) return String((e as { message: unknown }).message)
  return typeof e === 'string' ? e : ''
}

// The one place raw failures become words a person can act on. Our own sentences pass; hosts, codes and exception names never do.
// sending: the failure came from handing a transaction to the network. Any other Solana error is a failed question (a busy node, a bad read), and no transaction was refused.
export function friendlyError(e: unknown, sending = false): string {
  const status = e && typeof e === 'object' ? (e as { status?: unknown }).status : undefined
  if (status === 429) return 'Too many tries. Wait a minute, then try again.'
  if (typeof status === 'number' && (status === 404 || status >= 500)) return 'That could not load right now. Try again in a minute.'
  const text = messageOf(e).trim()
  if (SLOW.test(text)) return WALLET_SLOW
  if (REFUSED.test(text)) return sending ? NETWORK_REFUSED : READ_FAILED
  if (DENIED.test(text)) return CONNECTION_REFUSED
  if (OFFLINE.test(text)) return NO_CONNECTION
  if (CLOSED.test(text)) return CLOSED_WALLET
  if (NOT_INSTALLED.test(text)) return NO_WALLET
  if (!text || text.length > 220 || TECHNICAL.test(text)) return GENERIC
  return text
}
