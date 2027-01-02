// Counts the steps that decide growth. An event is a name, plus the basket week for a bought basket. Nothing else about the person or the purchase goes in.
export type UsageEvent = 'first_open' | 'first_scan' | 'basket_reviewed' | 'basket_bought' | 'share_tapped' | 'link_opened'

export interface UsagePayload {
  id: string
  event: UsageEvent
  week?: string
}

// 'done' the server has it, 'drop' it will never be taken, 'later' try again on a later step or app start.
export type Sent = 'done' | 'drop' | 'later'

export interface UsageStorage {
  getString(key: string): string | undefined
  set(key: string, value: string): void
}

interface State {
  id: string
  since: number
  sent: string[]
  pending: string[]
}

interface Order {
  week: string
  createdAt: number
  legs: readonly { status: string }[]
}

export function createUsage(deps: { storage: UsageStorage; send: (payload: UsagePayload) => Promise<Sent>; newId: () => string; now: () => number }) {
  const { storage, send } = deps
  const save = (state: State) => storage.set('state', JSON.stringify(state))
  const read = (): State => {
    const raw = storage.getString('state')
    if (raw) return JSON.parse(raw) as State
    const state = { id: deps.newId(), pending: [], sent: [], since: deps.now() }
    save(state)
    return state
  }
  // Its own key: the choice to switch off must not depend on the rest being readable.
  const isOff = () => storage.getString('off') === '1'
  let flushing: Promise<void> | null = null

  async function drain() {
    const tried = new Set<string>()
    for (;;) {
      if (isOff()) return
      const { id, pending } = read()
      const key = pending.find((k) => !tried.has(k))
      if (!key) return
      tried.add(key)
      const [event, week] = key.split('.') as [UsageEvent, string?]
      const result = await send({ event, id, ...(week ? { week } : {}) }).catch((): Sent => 'later')
      if (result === 'later') continue
      const state = read()
      save({ ...state, pending: state.pending.filter((k) => k !== key), sent: [...state.sent, key] })
    }
  }

  const flush = () => (flushing ??= drain().finally(() => (flushing = null)))

  // Each step is reported once for this install, a bought basket once per week.
  function track(event: UsageEvent, week?: string) {
    if (isOff()) return Promise.resolve()
    const key = week ? `${event}.${week}` : event
    const state = read()
    if (!state.sent.includes(key) && !state.pending.includes(key)) save({ ...state, pending: [...state.pending, key] })
    return flush()
  }

  return {
    flush,
    isOff,
    setOff(off: boolean) {
      storage.set('off', off ? '1' : '0')
      // What had not left the phone is forgotten, not sent later.
      if (off) save({ ...read(), pending: [] })
    },
    track,
    // A basket counts once a purchase in it is confirmed on chain. Orders from before this install was counted are left alone.
    async trackBought(orders: readonly Order[]) {
      if (isOff()) return
      const { since } = read()
      for (const o of orders) if (o.createdAt >= since && o.legs.some((l) => l.status === 'confirmed')) await track('basket_bought', o.week)
    },
  }
}
