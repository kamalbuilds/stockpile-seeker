// What the approval notice says. The engine keeps waiting for the wallet after the timer reaches zero and may still send, so zero never says "not sent" and never offers a second go. What happened after that is only what the engine returned.
export function windowWords(left: number, noun: 'purchase' | 'sale'): { title: string; body: string; tone: 'ink' | 'warn' } {
  if (left > 0)
    return {
      body: `Approve the ${noun} in your wallet. If the time runs out, this screen says whether anything was sent.`,
      title: `Approve in your wallet within ${left} seconds`,
      tone: left > 8 ? 'ink' : 'warn',
    }
  return {
    body: `Your wallet can still send it if you approve now. Do not start another ${noun} until this screen says what happened.`,
    title: 'Time is nearly up. Still waiting for your wallet',
    tone: 'warn',
  }
}
