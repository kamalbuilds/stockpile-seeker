const KNOWN: Record<string, string> = {
  'alphabet-class-a': 'Google',
  amd: 'AMD',
  'anheuser-busch-inbev-sa': 'Anheuser-Busch InBev',
  'brown-forman-corporation-class-b': 'Brown-Forman',
  'hormel-foods-corporation': 'Hormel Foods',
  'logitech-international-s-a': 'Logitech',
  'meta-platforms': 'Meta',
}

const LEGAL = /\s*(\((class [a-z])\)|class [a-z]|plc|s\.a\.|sa|inc\.?|corp\.?|corporation)\s*$/i

// The name on the shelf and on receipts: the one people say out loud, never a share class or a legal suffix.
export function displayName(id: string | null, name: string): string {
  if (id && KNOWN[id]) return KNOWN[id]
  let out = name
  for (let prev = ''; prev !== out; ) {
    prev = out
    out = out.replace(LEGAL, '')
  }
  return out || name
}
