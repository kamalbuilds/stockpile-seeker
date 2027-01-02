// The newest version, always from here: the link is part of the app, so our service can ask for an update and never say where it comes from.
export const UPDATE_URL = 'https://github.com/kamalbuilds/stockpile-seeker/releases/latest'

// Where buying is open and this version can no longer buy. It stands in for the buttons to buy and for nothing else.
export const UPDATE_TO_BUY = {
  body: 'Stockpile changed how it trades, and this version is too old to buy. Install the new one over it: your spending and your baskets stay on this phone.',
  holdings: 'Nothing was bought. You can still see and sell what you hold.',
  title: 'Update to keep buying',
}

// Everywhere else: next to a sale that still works, and under a refusal to buy. It invites nothing and replaces nothing.
export const UPDATE_NOTE = {
  body: 'A newer version of Stockpile is out. Install it over this one when you can.',
  sale: 'A newer version of Stockpile is out. You can sell here as before. If a sale does not go through, install the new version and try again.',
  title: 'Update Stockpile',
}
