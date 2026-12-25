// A row of text beside figures that must stay whole: when the text column cannot keep its basis (large font, narrow screen) the figures drop under it instead of squeezing it.
// flexShrink must stay 0: with one grow-and-shrink child Yoga sets that child's basis to 0 before it breaks lines, so the row never wraps. maxWidth keeps a lone column inside a line narrower than its basis.
export const wrapRow = { alignItems: 'center', flexDirection: 'row', flexWrap: 'wrap', gap: 8 } as const
export const wrapMain = { flexBasis: 150, flexGrow: 1, flexShrink: 0, maxWidth: '100%' } as const
export const wrapSide = { marginLeft: 'auto' } as const
