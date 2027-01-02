import { atom } from 'nanostores'

// One answer to "may the app invite a buy here", with three states. Only a clear answer from the service is kept.
export type Gate = { state: 'allowed' } | { state: 'refused'; reason: string } | { state: 'unknown' }

export const NOT_HERE = 'Buying is not available in your country. You can still view and sell holdings.'
export const UNREAD = 'Your country could not be read, so buying is off. You can still view and sell holdings.'

// What the service last said clearly, by the country chosen on the phone when it was asked.
export const $answers = atom<Readonly<Record<string, Gate>>>({})

// Clear: a 200 listing its issuers, a 451, or the service's own 503 for a country it cannot read. A dropped
// connection, a timeout, a 429 or any other error says nothing, so the last clear answer stands.
export function clearAnswer(status: number | undefined, body: unknown): Gate | null {
  const b = body as { issuers?: unknown; error?: unknown } | null
  if (status === 200 && Array.isArray(b?.issuers)) return { state: 'allowed' }
  if (status === 451) return { reason: NOT_HERE, state: 'refused' }
  return status === 503 && /country/i.test(String(b?.error)) ? { reason: UNREAD, state: 'refused' } : null
}

// Every call that hears the service writes here, so all screens change at once.
export function heard(country: string | null, status: number | undefined, body: unknown): Gate | null {
  const answer = clearAnswer(status, body)
  if (answer) $answers.set({ ...$answers.get(), [country ?? '']: answer })
  return answer
}

// blocked is the phone's own rule for the chosen country. Nothing clear heard yet is not an allowed answer.
export function gateOf(blocked: string | null, answer: Gate | undefined): Gate {
  if (answer?.state === 'refused') return answer
  if (blocked) return { reason: blocked, state: 'refused' }
  return answer ?? { state: 'unknown' }
}

// Book only on a clear yes, cancel on a clear no, leave things as they are while unknown.
export const reminderAction = (gate: Gate, on: boolean): 'book' | 'cancel' | 'keep' =>
  gate.state === 'refused' ? 'cancel' : gate.state === 'allowed' && on ? 'book' : 'keep'

export type WalletMode = 'sign' | 'signAndSend' | 'none'

// A wallet that cannot hand back a signed transaction sends for itself.
export const walletMode = (canSignOnly: boolean, supported: WalletMode): WalletMode => (canSignOnly && supported === 'sign' ? 'sign' : 'signAndSend')

// Such a wallet can buy here and cannot sell here: it is said before the first approval, and the button waits for the tap.
export const sellWarning = (mode: WalletMode | null | undefined) =>
  mode === 'signAndSend'
    ? {
        body: "Your wallet signs and sends in one step. You can buy with it here, and to sell you will need your wallet's own swap or another swap app.",
        title: 'Selling happens outside this app',
      }
    : null
export const sellHeld = (mode: WalletMode | null | undefined, agreed: boolean) => sellWarning(mode) !== null && !agreed

// Every sentence and button label that invites a buy, or speaks of a purchase to come. Screens take them from here, so
// the words change together when buying is refused or not yet checked.
export function buyWords(gate: Gate) {
  const ok = gate.state === 'allowed'
  const pick = <T>(yes: T, no: T) => (ok ? yes : no)
  return {
    assetLabel: (cheapest: boolean) => pick(cheapest ? 'Cheapest to buy here' : 'Token offered here', 'On Solana'),
    basketLabel: pick("This Friday's basket", 'Your split'),
    closedStrip: (offered: boolean) => (ok && offered ? ' You can buy it right now, hours before any broker opens.' : ''),
    emptyBody: (day: string) => pick(`Add a brand you pay for and it counts every week. What you record now goes in the basket that opens ${day}.`, 'Add a brand you pay for and it counts every week.'),
    emptyTitle: pick('Nothing to buy yet', 'Nothing recorded yet'),
    footer: (recorded: string, day: string) => pick(`Recorded for the next basket: ${recorded}, plus your habits. It opens ${day}.`, null),
    historyEmpty: pick('Your first approved basket shows up here, one receipt per Friday.', 'Receipts show up here.'),
    historyOpen: pick("Open this week's basket", null),
    holdings: pick('You hold what you buy in your own wallet. Stockpile never holds it.', null),
    homeTitle: pick('Buy a little of what you spend on', 'What you spend on'),
    nextBasket: (day: string) => pick(`The next basket opens ${day}.`, null),
    scanSaved: (what: string) => pick(`${what} added to this Friday's basket.`, `${what} recorded.`),
    scanSetup: pick('Set up your basket to record this', 'Set up to record this'),
    setupBrands: pick('Tap the brands in your week. Each Friday you buy a little of their stock token.', 'Tap the brands in your week. You can follow their stock prices.'),
    skipped: (day: string) => pick(`Nothing is bought. The next basket opens ${day}.`, 'Nothing is bought.'),
    spendNext: (day: string) => pick({ sub: `Opens ${day}.`, title: 'Waiting for the next basket' }, { sub: `Dated from ${day}.`, title: 'Recorded for next week' }),
    spendNow: pick({ sub: 'Spending dated this week. It is bought on the next approval.', title: 'In the basket open now' }, { sub: 'Spending dated this week.', title: 'Recorded this week' }),
    spendOlder: pick('Dated before this week. A basket only counts its own week.', 'Dated before this week.'),
    statementBack: pick('Back to the basket', 'Back'),
    statementNext: (day: string) => pick(`In the basket that opens ${day}`, 'Recorded for next week'),
    statementNextCount: (n: number, day: string) => pick(`${n} for the basket that opens ${day}.`, `${n} dated next week.`),
    statementNextTitle: (day: string) => pick(`Counts toward the basket that opens ${day}`, `Dated from ${day}`),
    statementNextSub: (date: string | null) => pick(`Dated ${date} or later. They wait for that basket.`, `Dated ${date} or later.`),
    statementNow: pick('In the basket open now', 'Recorded this week'),
    statementNowCount: (n: number) => pick(`${n} for the basket open now.`, `${n} dated this week.`),
    statementNowTitle: pick('Counts in the basket open now', 'Dated this week'),
    statementOld: pick('A basket only counts the week it belongs to. These stay out.', 'Older than this week. These stay out.'),
    walletSol: pick('A little SOL pays the network fee each time you approve a basket.', 'A little SOL pays network fees.'),
    walletIntro: pick(
      'A wallet is a free app that keeps your USDC and every stock token you buy. Each Friday basket is bought straight into it, and nothing moves until you approve it there.',
      'A wallet is a free app that keeps your USDC and your tokenized stocks. Anything you sell is signed there.',
    ),
    weeklyNote: pick('USDC, split across your companies each Friday.', null),
  }
}
