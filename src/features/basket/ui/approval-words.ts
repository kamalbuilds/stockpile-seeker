// What the approval notice says. The words never tick: a wallet on top of the app stops the clock on screen, so a number would freeze and lie. They name how much time is left in bands and the screen picks the band again from the clock whenever it can.
// The engine keeps waiting for the wallet after the time reaches zero and may still send, so zero never says "not sent" and never offers a second go. What happened after that is only what the engine returned.
// left is null until the engine has said when the wallet window ends.
export function windowWords(left: number | null, noun: 'purchase' | 'sale'): { title: string; body: string; tone: 'ink' | 'warn' } {
  if (left === null || left > 0)
    return {
      body: `Approve the ${noun} in your wallet. If the time runs out, this screen says whether anything was sent.`,
      title: left === null || left > 45 ? 'You have about a minute to approve' : left > 15 ? 'You have less than a minute to approve' : 'You have only a few seconds to approve',
      tone: left !== null && left <= 15 ? 'warn' : 'ink',
    }
  return {
    body: `Your wallet can still send it if you approve now. Do not start another ${noun} until this screen says what happened.`,
    title: 'Time is nearly up. Still waiting for your wallet',
    tone: 'warn',
  }
}
