# Stockpile

**Your week, bought as stock tokens.**

[Demo video](https://github.com/kamalbuilds/stockpile-seeker/releases/download/v0.2.0/stockpile-demo.mp4) · [Android APK](https://github.com/kamalbuilds/stockpile-seeker/releases/download/v0.4.0/stockpile-v0.4.0.apk)

Stockpile is an Android app for Solana Seeker. It notes what you spent, and on Friday offers a small basket of tokenized stocks in those companies. You approve it in your own wallet.

A tokenized stock follows a company's share price. It is not a share and carries no shareholder rights, and its value can fall.

## What happens

1. **You say what you pay for.** Set habits once, such as a weekly McDonald's or a monthly Netflix bill, add one-off buys, scan a barcode, or paste lines from a bank statement, which is read on the phone.
2. **Friday splits your amount.** $5 unless you change it, from $1 to $100, across the companies you paid, in proportion to what you spent. Money with no listed company goes to an S&P 500 token, at most a fifth of the basket when companies are in it. At least $1 a line, five lines at most.
3. **Each line is checked.** A price impact over 1%, a quote more than 5% from CoinGecko's price, or a round trip that loses more than 2% leaves a stock out. The app lists what it left out, why, and where the money went.
4. **You approve.** The review shows every cost and links the issuer's legal documents. One approval covers the basket when your wallet can sign the purchases together, and the app says first if it needs more.
5. **The tokens are in your wallet.** Sell them back to USDC in the app if your wallet can sign without sending. If it cannot, the app says so before you buy.

You can also scan a single product. The camera reads the barcode, a brand graph of 296 brand names and 76 companies finds the maker, and the company's page compares its Solana tokens by price, liquidity and a live Jupiter route. Scanned companies stay on your shelf.

Buying is offered only where the token issuers' published country rules and the app's own list allow it. The rules, their source links and the date they were read are in [`server/lib/countries.js`](server/lib/countries.js). The app does not block viewing or selling by country.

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

The APK holds no API key. All CoinGecko calls go through `server/`, a set of Vercel functions at `https://shelf-api-rose.vercel.app`. The key lives only in the Vercel environment. The proxy only answers fixed routes (`/api/asset`, `/api/insights`, `/api/wallet`, `/api/discover`, `/api/lookup`, `/api/search`, `/api/prices`, `/api/catalog`, `/api/basket`, `/api/country`, `/api/mints`), validates every parameter, isolates each CoinGecko call so one slow endpoint never blanks a screen, so it cannot be used as an open CoinGecko relay.

## Run it

```bash
npm install
npx expo prebuild -p android
npx expo run:android   # builds and opens it on your phone, needs JDK 17
```

Server:

```bash
cd server
COINGECKO_API_KEY=... node check.mjs      # self-check against live data
vercel deploy --prod                      # set COINGECKO_API_KEY in the Vercel project
```
