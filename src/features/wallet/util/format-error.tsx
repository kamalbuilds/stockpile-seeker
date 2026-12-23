import { friendlyError } from '@/features/shell/util/friendly-error'

export function formatError(error: unknown) {
  return friendlyError(error)
}
