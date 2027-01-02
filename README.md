# Stockpile

**Your weekly spending, now in stock tokens.**

[Demo video](https://github.com/kamalbuilds/stockpile-seeker/releases/download/v0.2.0/stockpile-demo.mp4) · [Android APK](https://github.com/kamalbuilds/stockpile-seeker/releases/download/v0.4.0/stockpile-v0.4.0.apk)

**Scan what you buy. Buy a token that follows the share price of the company that makes it.**

Stockpile is a native Android app for Solana Seeker. Point the camera at the barcode on a Coke can, a bag of Doritos or a box of Tide. Stockpile reads the barcode, works out which listed company makes that product, and opens that company's tokenized stock on Solana. Then you can buy $5 of it, signed in your own wallet.

Every Solana version of the stock gets compared side by side. Stockpile picks the one with real liquidity, a live Jupiter route and the lowest price.

## The Friday basket

Tell Stockpile what you pay for each week. On Friday it splits a small budget across those companies, puts spending with no listed token into an S&P 500 token, and shows every fee before you approve the purchase once in your own wallet. Anything it leaves out is listed with the reason and where the money went.

Buying is offered only where the token issuer's published country rules allow it. The rules, their source links and the date they were read are in [`server/lib/countries.js`](server/lib/countries.js). Holdings can be viewed and sold everywhere.

## What happens when you scan

1. **Barcode to product.** The camera reads EAN/UPC codes. The product comes from Open Food Facts, Open Beauty Facts, Open Products Facts or UPCitemdb.
2. **Product to company.** A brand graph maps 296 brand names to 76 companies, for example Sprite to Coca-Cola, Cadbury to Mondelez and Gatorade to PepsiCo. 62 of those companies have tokenized stock on Solana (checked against `/rwas/{id}?tokens=true`).
3. **Company to tokenized stock.** CoinGecko's RWA endpoints list every issuer's token for that company: xStocks, Ondo, Backpack Securities, Securitize and the pre-IPO issuers.
4. **Issuer comparison.** For each Solana token, Stockpile shows the onchain price, the premium or discount against the all-issuer price, pool liquidity, 24h volume and whether Jupiter prices it right now. The price impact of your own amount is on the review before you approve.
5. **Wall Street is closed, Solana isn't.** Outside NYSE hours, Stockpile shows how far the token has moved since the last 4:00 PM ET close, so you can act hours before a broker opens.
6. **Buy.** Jupiter Swap API V2 returns the swap (pay with USDC or SOL). The app puts the transaction together, proves every account and amount in it, simulates it on mainnet and checks what selling straight back would cost. Your wallet signs exactly the swap you reviewed, so the least you receive is the number on the screen. The app buys only the 99 issuer tokens on the list that ships with it ([`issuer-mints.ts`](src/features/shelf/util/issuer-mints.ts)), each checked against the chain and Jupiter's verified list. Your wallet signs it through Mobile Wallet Adapter. Stockpile then polls mainnet until the transaction is confirmed.
7. **Your shelf.** Every scan is saved with the price at the moment you scanned it. The Shelf tab shows what $5 in each scanned brand would be worth now.

## Live on mainnet

A $0.10 USDC buy of Coca-Cola, run through the same path the app uses (Stockpile API picks the issuer, Jupiter quotes and builds the swap, the wallet signs, Stockpile polls until confirmed), finalized on Solana mainnet:

- Transaction: [62qwVFi5…GtfT](https://solscan.io/tx/62qwVFi5yWC62TnWL9ELNj6jpixfG7d4KEAG7nQuaEW2YpGW28kecqGYw2d174sGkUJKyQSvMT6GKVJdUtTtGfT)
- Received: 0.00107017 KOx (xStocks) for 0.10 USDC
- Reproduce: `node scripts/proof-buy.mjs <keypair.json> coca-cola 0.1`

## How CoinGecko API is used

| Feature | Endpoint |
|---|---|
| Company, issuers and Solana mints | `/rwas/{id}?tokens=true&tokenized_market_data=true` |
| 7-day chart and last NYSE close | `/rwas/{id}/market_chart?days=7` |
| Per-issuer onchain price, liquidity, volume, decimals | `/onchain/networks/solana/tokens/multi/{mints}` |
| Brand graph build | `/rwas/list` |
| Stockpile portfolio prices | `/rwas/{id}` |
| Holders now and 7 days ago | `/onchain/networks/solana/tokens/{mint}/holders_chart` |
| Top-10 holder concentration | `/onchain/networks/solana/tokens/{mint}/top_holders` |
| Live tape: buys vs sells, last trade | `/onchain/networks/solana/pools/{pool}/trades` |
| 48-hour candles of the Solana token | `/onchain/networks/solana/pools/{pool}/ohlcv/hour?limit=48` |
| Solana vs exchanges: best venue price, spread, 2% depth | `/rwas/{id}/tickers?depth=true` |
| Smart money: top traders and realized profit | `/onchain/networks/solana/tokens/{mint}/top_traders` |
| Token facts: authorities, websites, verification | `/onchain/networks/solana/tokens/{mint}/info` |
| Prices in the phone's own currency | `/simple/price?ids=usd-coin&vs_currencies={cur}` |
| Connected wallet's tokenized stocks with PnL | `/onchain/wallets/{address}/pnl?networks=solana` |
| Discover: most traded tokenized stocks today | `/rwas/markets` |

Every screen that shows CoinGecko data credits CoinGecko with a link.

## How Solana Mobile is used

- Built from the official `expo-kit-wallet` template (`npx solana-mobile@latest create`).
- Mobile Wallet Adapter handles connect, `signTransactions` for the basket and `signAndSendTransaction` for wallets that only send.
- The wallet tab shows the user's .skr domain and a Seeker Genesis Token badge.

## API key handling

The APK holds no API key. All CoinGecko calls go through `server/`, a set of Vercel functions at `https://shelf-api-rose.vercel.app`. The key lives only in the Vercel environment. The proxy only answers fixed routes (`/api/asset`, `/api/insights`, `/api/wallet`, `/api/discover`, `/api/lookup`, `/api/search`, `/api/prices`, `/api/catalog`, `/api/basket`, `/api/country`, `/api/mints`, `/api/app`), validates every parameter, isolates each CoinGecko call so one slow endpoint never blanks a screen, so it cannot be used as an open CoinGecko relay.

The phone asks Jupiter directly and without a key, one price check at a time, at the pace Jupiter reports. `/api/app` tells installed apps which Jupiter host and API version to use, from a list of Jupiter hosts compiled into the app.

## Run it

```bash
npm install            # Node 24 or newer
npm test
npx expo prebuild -p android
npx expo run:android   # builds and opens it on your phone, needs JDK 17
```

Server:

```bash
cd server
COINGECKO_API_KEY=... node check.mjs      # self-check against live data
vercel deploy --prod                      # set COINGECKO_API_KEY in the Vercel project
```
