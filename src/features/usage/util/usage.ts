// Counts the steps that decide growth, for people who said yes. An event is a name, plus the basket week for a bought basket. Nothing else about the person or the purchase goes in.
export type UsageEvent = 'first_scan' | 'basket_reviewed' | 'basket_bought' | 'share_tapped' | 'link_opened'

// The question is put after one of these has just finished, never before.
const ASK_AFTER: readonly UsageEvent[] = ['first_scan', 'basket_reviewed']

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
  remove(key: string): unknown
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

export function createUsage(deps: {
  storage: UsageStorage
  send: (payload: UsagePayload) => Promise<Sent>
  erase: (id: string) => Promise<boolean>
  ask: () => Promise<boolean>
  newId: () => string
  now: () => number
}) {
  const { storage } = deps
  // 'yes', 'no' or never answered. Only 'yes' lets anything be stored for counting or sent.
  const answer = () => storage.getString('consent')
  const isOn = () => answer() === 'yes'
  const read = (): State | null => {
    const raw = isOn() ? storage.getString('state') : undefined
    return raw ? (JSON.parse(raw) as State) : null
  }
  const save = (state: State) => storage.set('state', JSON.stringify(state))
  // Ids whose records still have to be deleted from the server. An id leaves this list, and the phone, once that has happened.
  const erasing = (): string[] => JSON.parse(storage.getString('erase') ?? '[]') as string[]
  const setErasing = (ids: string[]) => (ids.length ? storage.set('erase', JSON.stringify(ids)) : void storage.remove('erase'))
  let asking = false

  // With counts off, an id still on the phone belongs on the delete list. Run again after a crash, it finishes the move.
  function retire() {
    const raw = isOn() ? undefined : storage.getString('state')
    if (!raw) return
    setErasing([...erasing(), (JSON.parse(raw) as State).id])
    storage.remove('state')
  }

  async function drain() {
    retire()
    for (const id of erasing()) {
      if (await deps.erase(id).catch(() => false)) setErasing(erasing().filter((x) => x !== id))
    }
    const tried = new Set<string>()
    for (;;) {
      const state = read()
      const key = state?.pending.find((k) => !tried.has(k))
      if (!state || !key) return
      tried.add(key)
      const [event, week] = key.split('.') as [UsageEvent, string?]
      const result = await deps.send({ event, id: state.id, ...(week ? { week } : {}) }).catch((): Sent => 'later')
      if (result === 'later') continue
      const after = read()
      // Switched off, or off and on again, while it was on the way: the new state is not this send's to change.
      if (after?.id !== state.id) continue
      save({ ...after, pending: after.pending.filter((k) => k !== key), sent: [...after.sent, key] })
    }
  }

  // One at a time and in order, so a delete never overtakes a record that is still on its way.
  let queue: Promise<void> = Promise.resolve()
  const flush = () => (queue = queue.then(drain, drain))

  // Each step is reported once, a bought basket once per week.
  function add(event: UsageEvent, week?: string) {
    const state = read()
    const key = week ? `${event}.${week}` : event
    if (state && !state.sent.includes(key) && !state.pending.includes(key)) save({ ...state, pending: [...state.pending, key] })
    return flush()
  }

  function setOn(on: boolean) {
    if (on && !isOn()) {
      retire()
      save({ id: deps.newId(), pending: [], sent: [], since: deps.now() })
      storage.set('consent', 'yes')
    }
    if (!on) {
      storage.set('consent', 'no')
      retire()
    }
    return flush()
  }

  return {
    flush,
    isOn,
    setOn,
    async track(event: UsageEvent, week?: string) {
      if (isOn()) return add(event, week)
      if (answer() !== undefined || asking || !ASK_AFTER.includes(event)) return
      asking = true
      try {
        const yes = await deps.ask()
        // Answered in Settings while the question was up: that answer stands.
        if (answer() !== undefined) return
        await setOn(yes)
        // The step just finished is the only one from before the yes that is counted.
        if (yes) await add(event, week)
      } finally {
        asking = false
      }
    },
    // A basket counts once a purchase in it is confirmed on chain. Orders from before the yes are left alone.
    async trackBought(orders: readonly Order[]) {
      const state = read()
      if (!state) return
      for (const o of orders) if (o.createdAt >= state.since && o.legs.some((l) => l.status === 'confirmed')) await add('basket_bought', o.week)
    },
  }
}
