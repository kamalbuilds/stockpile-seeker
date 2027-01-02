// Said on a basket review and a retry review, where several issuers' tokens can be in one approval.
export const NOT_SOLD_TO = 'These tokens are not sold to US persons, or to residents of the US, India, the UK, Canada, Australia or other restricted countries.'

// The legal documents of each issuer whose token can be bought here. says: what the issuer's own documents hold a
// buyer to. An issuer with no such statement gets its link only.
const DOCS: Record<string, { label: string; url: string; says?: string }> = {
  'Ondo Finance': { label: 'Ondo: secondary market restrictions', url: 'https://docs.ondo.finance/ondo-stocks/secondary-market-restrictions' },
  xStocks: {
    label: 'xStocks: prospectus and legal documents',
    says: "By buying, the issuer treats you as having read its prospectus and this token's final terms, and as accepting its warning that the token suits only people who understand the risk and can afford to lose the full amount.",
    url: 'https://assets.backed.fi/legal-documentation',
  },
}

export const issuerDocs = (issuers: readonly (string | null | undefined)[]) =>
  [...new Set(issuers)].flatMap((i) => (i && Object.hasOwn(DOCS, i) ? [DOCS[i]] : []))
