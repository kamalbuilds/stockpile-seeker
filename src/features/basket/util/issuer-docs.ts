// The legal documents of each issuer whose token can be bought here.
const DOCS: Record<string, { label: string; url: string }> = {
  'Ondo Finance': { label: 'Ondo: notes and terms', url: 'https://docs.ondo.finance/ondo-stocks/important-notes' },
  xStocks: { label: 'xStocks: prospectus and legal documents', url: 'https://assets.backed.fi/legal-documentation' },
}

export const issuerDocs = (issuers: readonly (string | null | undefined)[]) =>
  [...new Set(issuers)].flatMap((i) => (i && Object.hasOwn(DOCS, i) ? [DOCS[i]] : []))
