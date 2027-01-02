// The newest version, always from here: the link is part of the app, so our service can ask for an update and never say where it comes from.
export const UPDATE_URL = 'https://github.com/kamalbuilds/stockpile-seeker/releases/latest'

// What a version that can no longer trade says, by where the person is.
export function updateWords(place: 'basket' | 'stock' | 'sale') {
  return {
    action: 'Get the new version',
    body:
      place === 'sale'
        ? 'Stockpile changed how it trades, and this version is too old to sell. Install the new one and this sale is here again.'
        : 'Stockpile changed how it trades, and this version is too old to buy or sell. Install the new one over it: your spending and your baskets stay on this phone.',
    holdings: place === 'sale' ? 'Nothing was sold.' : 'Nothing was bought or sold.',
    title: place === 'sale' ? 'Update to sell' : 'Update to keep buying',
  }
}
