// Joins sentences with one full stop between and one at the end, whether or not a part brought its own.
export const sentences = (parts: readonly (string | null | undefined | false)[]) =>
  parts
    .map((s) => (s ? s.trim().replace(/\.+$/, '') : ''))
    .filter(Boolean)
    .map((s) => (/[!?]$/.test(s) ? s : s + '.'))
    .join(' ')
