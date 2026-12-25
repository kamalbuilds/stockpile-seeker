// A row of text beside figures that must stay whole: when the text column would be squeezed narrower than its basis (large font, narrow screen) the figures drop under it, right aligned, instead of cutting either.
export const wrapRow = { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8 } as const
export const wrapMain = { flexBasis: 150, flexGrow: 1, flexShrink: 1 } as const
export const wrapSide = { marginLeft: 'auto' } as const
