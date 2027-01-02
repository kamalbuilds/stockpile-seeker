import { INDEX_LEG, INDEX_NAME, MAX_LEGS, MICROS, MIN_BUDGET_MICROS, MIN_LEG_MICROS, planBasket, weekKey, whereItWent, type BasketPlan, type Dropped, type PlanInput } from '../util/basket'

// One line per company the person spends on that the plan does not buy, each with the rule that left it out. The engine drops the lightest
// companies until at most five legs remain (the index share is one) and every leg is at least one dollar, so a company ranked past the
// company limit was left out by the count, and one inside it by its dollar share. Rank is by weekly spend, as the engine counts it.
export function leftOutLines(input: PlanInput, plan: BasketPlan, nameOf: (assetId: string) => string): string[] {
  const bought = new Set(plan.legs.map((l) => l.assetId))
  // Regular bills and what was recorded for this basket: either can be squeezed out.
  const recorded = input.entries.filter((e) => weekKey(e.at) === input.week)
  const ids = [...new Set([...input.habits, ...recorded].map((h) => h.assetId ?? ''))].filter((id) => id && id !== INDEX_LEG && !input.excluded?.includes(id))
  const weight = (id: string) =>
    planBasket({
      ...input,
      budgetMicros: MIN_BUDGET_MICROS,
      entries: input.entries.filter((e) => e.assetId === id),
      excluded: [],
      habits: input.habits.filter((h) => h.assetId === id),
      indexRoutable: false,
    }).legs[0]?.spendCents ?? 0
  const ranked = ids.map((id) => ({ id, w: weight(id) })).sort((a, b) => (a.w === b.w ? (a.id < b.id ? -1 : 1) : b.w - a.w))
  const room = MAX_LEGS - (plan.indexMicros > 0 ? 1 : 0)
  const budget = plan.indexMicros + plan.legs.reduce((s, l) => s + l.micros, 0)
  return ranked.flatMap(({ id }, rank) => {
    if (bought.has(id)) return []
    const name = nameOf(id)
    return rank >= room
      ? [`${name}: you spend more on ${room} other companies, and a basket buys at most ${MAX_LEGS} stocks${plan.indexMicros > 0 ? ', with the S&P 500 token counting as one' : ''}.`]
      : [tooSmall(name, budget)]
  })
}

// The review quotes the preview's own plan: it carries what the preview already left out.
export const planToQuote = (preview: { plan: BasketPlan } | undefined, plan: BasketPlan): BasketPlan => preview?.plan ?? plan

const money = (micros: number) => '$' + (micros / MICROS).toFixed(2)
const tooSmall = (name: string, budget: number) =>
  `${name}: its part of a $${budget / MICROS} basket is under the $${MIN_LEG_MICROS / MICROS} a stock needs. Raise the amount to buy it too.`

// The Left out section: every leg found unbuyable with its dollars, where those dollars went, and every company that
// never made it into the plan. previous is the last basket when the person asked for the same again.
export function leftOutView({
  dropped,
  finalPlan,
  input,
  plan,
  again,
  last,
  nameOf,
}: {
  dropped: readonly Dropped[]
  finalPlan: BasketPlan | undefined
  input: PlanInput
  plan: BasketPlan
  again: boolean
  last: readonly { assetId: string }[]
  nameOf: (assetId: string) => string
}): { rows: (Dropped & { name: string })[]; lines: string[]; show: boolean } {
  const previous = again && last.length ? last : null
  const rows = dropped.map((d) => ({ ...d, name: nameOf(d.assetId) }))
  const went = finalPlan ? whereItWent(finalPlan) : { toCompanies: 0, toIndex: 0 }
  const bought = !!finalPlan && (finalPlan.legs.length > 0 || finalPlan.indexMicros > 0)
  const parts = [
    went.toIndex > 0 ? `${money(went.toIndex)} to the ${INDEX_NAME}` : null,
    went.toCompanies > 0 && finalPlan && finalPlan.legs.length > 0 ? `${money(went.toCompanies)} spread over the companies above` : null,
  ].filter(Boolean)
  const planned = new Set(plan.legs.map((l) => l.assetId))
  const listed = new Set(rows.map((r) => r.assetId))
  const never = (id: string) => `${nameOf(id)}: you chose never to buy this company.`
  const squeezed = previous
    ? previous.flatMap((l) => {
        if (listed.has(l.assetId)) return []
        if (l.assetId === INDEX_LEG) return (finalPlan ?? plan).indexMicros > 0 ? [] : [`${INDEX_NAME}: a basket under $5 has no S&P 500 part. Raise the amount to include it.`]
        if (planned.has(l.assetId)) return []
        return [input.excluded?.includes(l.assetId) ? never(l.assetId) : tooSmall(nameOf(l.assetId), input.budgetMicros)]
      })
    : leftOutLines(input, plan, nameOf).filter((line) => !rows.some((r) => line.startsWith(r.name + ':')))
  const left = rows.length > 0 || squeezed.length > 0
  const where = !finalPlan || !left ? null : !bought ? 'Nothing is bought, so nothing is spent.' : rows.length && parts.length ? `Where that money goes: ${parts.join(', ')}.` : null
  const lines = [where, ...squeezed, squeezed.length && bought ? 'Their money is split over what is bought above.' : null].filter((line): line is string => !!line)
  // Lines alone open the section: on a repeat of last time there may be no dropped row to show them under.
  return { lines, rows, show: rows.length > 0 || lines.length > 0 }
}
