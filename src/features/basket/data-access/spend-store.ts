import { useStore } from '@nanostores/react'
import { atom } from 'nanostores'
import { createMMKV } from 'react-native-mmkv'

import { DEFAULT_BUDGET_MICROS, MAX_BUDGET_MICROS, MIN_BUDGET_MICROS, type Entry, type Habit } from '../util/basket'
import { CURRENCIES } from '../util/statement'

export interface Spend {
  entries: Entry[]
  habits: Habit[]
  budgetMicros: number
  // One spending currency for every entry and habit. Null until the user picks it.
  currency: string | null
  // Country of residence (ISO 3166-1 alpha-2), stated before the first buy.
  country: string | null
  // Companies the user never wants in a basket.
  never: string[]
  // Baskets (keyed by weekKey) the user skipped.
  skippedWeeks: string[]
}

export type NewEntry = Pick<Entry, 'assetId' | 'name' | 'image' | 'amountCents'> & { at?: number }
export type NewHabit = Pick<Habit, 'assetId' | 'name' | 'image' | 'amountCents' | 'every'>

const storage = createMMKV({ id: 'spend' })
const KEY = 'spend'
const MAX_CENTS = 10_000_000

const empty = (): Spend => ({
  entries: [],
  habits: [],
  budgetMicros: DEFAULT_BUDGET_MICROS,
  currency: null,
  country: null,
  never: [],
  skippedWeeks: [],
})

function load(): Spend {
  try {
    return { ...empty(), ...(JSON.parse(storage.getString(KEY) ?? '{}') as Partial<Spend>) }
  } catch {
    return empty()
  }
}

const $spend = atom<Spend>(load())

function save(next: Spend) {
  storage.set(KEY, JSON.stringify(next))
  $spend.set(next)
}

const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8)

function checkCents(cents: number) {
  if (!Number.isInteger(cents) || cents < 1 || cents > MAX_CENTS)
    throw new RangeError('Enter an amount between 0.01 and 100,000')
}

function currencyOrThrow(s: Spend): string {
  if (!s.currency) throw new RangeError('Choose your spending currency first')
  return s.currency
}

export function getSpend(): Spend {
  return $spend.get()
}

export function useSpend(): Spend {
  return useStore($spend)
}

export function addEntry(e: NewEntry): Entry {
  const s = $spend.get()
  checkCents(e.amountCents)
  const entry: Entry = {
    id: newId(),
    assetId: e.assetId,
    name: e.name,
    image: e.image ?? null,
    amountCents: e.amountCents,
    currency: currencyOrThrow(s),
    at: e.at ?? Date.now(),
  }
  save({ ...s, entries: [entry, ...s.entries] })
  return entry
}

export function removeEntry(id: string) {
  const s = $spend.get()
  save({ ...s, entries: s.entries.filter((e) => e.id !== id) })
}

export function addHabit(h: NewHabit): Habit {
  const s = $spend.get()
  checkCents(h.amountCents)
  const habit: Habit = {
    id: newId(),
    assetId: h.assetId,
    name: h.name,
    image: h.image ?? null,
    amountCents: h.amountCents,
    currency: currencyOrThrow(s),
    every: h.every,
  }
  save({ ...s, habits: [habit, ...s.habits] })
  return habit
}

export function removeHabit(id: string) {
  const s = $spend.get()
  save({ ...s, habits: s.habits.filter((h) => h.id !== id) })
}

export function setBudget(budgetMicros: number) {
  if (!Number.isSafeInteger(budgetMicros) || budgetMicros < MIN_BUDGET_MICROS || budgetMicros > MAX_BUDGET_MICROS) {
    throw new RangeError('Weekly budget must be between $1 and $100')
  }
  save({ ...$spend.get(), budgetMicros })
}

// Amounts in two currencies are never added, so changing currency needs the spending cleared first.
export function setCurrency(code: string, { clear = false }: { clear?: boolean } = {}) {
  const s = $spend.get()
  if (!(CURRENCIES as readonly string[]).includes(code)) throw new RangeError('Unknown currency')
  if (s.currency === code) return
  const has = s.entries.length > 0 || s.habits.length > 0
  if (has && !clear) throw new RangeError('Clear your recorded spending to change currency')
  save({ ...s, currency: code, entries: [], habits: [] })
}

export function setCountry(code: string) {
  const c = code.trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(c)) throw new RangeError('Choose a country')
  save({ ...$spend.get(), country: c })
}

export function skipWeek(week: string) {
  const s = $spend.get()
  if (!s.skippedWeeks.includes(week)) save({ ...s, skippedWeeks: [...s.skippedWeeks, week] })
}

export function unskipWeek(week: string) {
  const s = $spend.get()
  save({ ...s, skippedWeeks: s.skippedWeeks.filter((w) => w !== week) })
}

export function neverBuy(assetId: string) {
  const s = $spend.get()
  if (!s.never.includes(assetId)) save({ ...s, never: [...s.never, assetId] })
}

export function allowAgain(assetId: string) {
  const s = $spend.get()
  save({ ...s, never: s.never.filter((a) => a !== assetId) })
}
