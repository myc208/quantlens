# QuantLens

**A multi-asset comparison workstation that shows its working.** Compare US and Singapore stocks, REITs, ETFs, market indices and crypto side by side, rank a 30-asset watchlist, test a portfolio allocation, and see what the tail of each asset's returns, its next earnings release, its market, its liquidity and four past crashes could do to a position. Every indicator, score, ratio, risk figure, trend regime and position size can be opened to reveal the formula, the raw inputs and the arithmetic, step by step.

[![Update market data and deploy](https://github.com/myc208/quantlens/actions/workflows/update-market-data.yml/badge.svg)](https://github.com/myc208/quantlens/actions/workflows/update-market-data.yml)

- **Site:** `https://myc208.github.io/quantlens/` (installable on a phone; opens offline)
- **Tests:** `https://myc208.github.io/quantlens/tests/engines.test.html`
- **Cost to run:** zero. No server, no database, no build step, no browser dependencies. The optional alerts and Telegram agent run on the free tiers of GitHub Actions, Cloudflare Workers and Gemini.

> QuantLens is an educational tool. Its trend regimes, scores, position sizes, risk figures and portfolio statistics come from fixed, published rules so that they can be checked. They describe the past, do not predict returns, and are not financial advice.

**What V6.0 adds: news that matters, and a site that looks after itself.** This is the last feature batch before QuantLens moves to maintenance.

- **Major news, confirmed.** An hourly watch reads every asset's news and sends a Telegram alert only when a story of a serious kind (fraud, bankruptcy, a trading halt, a guidance cut, a leadership exit and four more) is backed by the market's own move or by separately written headlines, or when the market as a whole falls hard. Gemini, if set up, may only stop an alert, never raise one. See [alerts](docs/telegram.md#major-news-and-market-shock-alerts-v60).
- **On the site:** a News tab with every story's link, an alert strip and a *since the last snapshot* strip above every view, a five-year record of every big fall and recovery and every past earnings move, the mix's dividend income, CSV downloads, and an app you can install that opens offline.
- **In Telegram:** `/news AMD`, `/alerts`, `/compare`, `/portfolio`, `/status` and buttons in the agent; earnings reactions and a Sunday week in review in the briefing; and optional private alerts when one of your own holdings crosses its stop.
- **For the years of maintenance:** a guard against bad price prints, backup prices from Binance and FRED when Yahoo fails, a daily health check that opens an issue when something stops, Dependabot, an automatic Worker deploy, `scripts/add_ticker.py`, tests of every view at phone, tablet and desktop widths, and [MAINTENANCE.md](MAINTENANCE.md).

Still stateless, still zero cost, still no forecast. Earlier versions: [version history](docs/design-notes.md#version-history).

---

## What it does

| Feature | What the user sees |
|---|---|
| **Compare** | Up to three assets in columns: trend regime and what followed it over four years, live or last price, a price chart with a dotted 30-day projection, period statistics, V6.0's five-year record (every big fall and how long the way back took), tail risk, market sensitivity, liquidity, upcoming events (with every past earnings move), technical indicators, fundamentals, recent headlines, correlation and suggested position size. |
| **Leaderboard** | The whole watchlist in one sortable table, ranked by trend regime and then 3-month relative strength by default (V5.2: or switched to the Decision Radar columns, ranked by tier and then score), with the Technical and Fundamental scores as separate columns, Beta and traded value, an `Earnings 23d` chip on any stock reporting within 30 days and the watchlist-wide regime track record in its header. It respects the screener filters, and shows as many columns as its own width allows. |
| **Portfolio sandbox** | Up to eight assets with weight sliders. V5.2: the mix on the Decision Radar (weight by tier and in dividend traps, the loss if every medium stop were hit). Annualised return, volatility, Sharpe ratio and diversification ratio, beta to the S&P 500, concentration and the effective number of bets, who carries the risk, and where the mix sits among 2,000 alternative mixes. A banner names holdings that are one crowded bet. **Crash replays** buy the mix at four S&P 500 highs and hold it to the lows, in your currency, against the index. |
| **News** | V6.0. The watchlist's latest stories in one tab, each with its outlet, age, tone, link and what the alert rules made of it, plus the related names (Nvidia, TSMC, Apple) whose news moves the watchlist. Refreshed every hour. |
| **Alerts and what changed** | V6.0. Above every view: the major-news and market-shock alerts of the last 30 days, and what changed since the snapshot before (the briefing's triggers), each collapsed to one line. |
| **Rotation** | The 26 tradable assets, or 11 groups at their median member, plotted by 3-month (across) and 1-month (up) relative strength: Leading, Weakening, Lagging or Improving. Against the S&P 500 in USD by default, or each asset's own market; a table twin lists every value. |
| **Market regime** | Normal, elevated or stressed, read from the VIX term structure, in the top bar and, while the curve is inverted, as a banner over every view. Context only: it changes no score, trend regime or position size. |
| **Decision Radar** | V5.0. A three-pillar macro regime (volatility, credit, rates) in the top bar; each asset's health tier (Healthy, Neutral, Dead Money) and 0-4 score on total return, and a dividend-trap check, in the screener and in Compare; and a Two-Stage Stop Planner for a short, medium or long hold: the initial stop, the breakeven trigger and the trail as percentages and tick-rounded prices, widened by the regime, with ex-dividend and earnings-gap warnings. Descriptions and risk boundaries, not forecasts or advice. |
| **Market sensitivity** | Beta, R², idiosyncratic volatility, and 1- and 3-month relative strength against each asset's benchmark: `^GSPC` for US and London listings, `^STI` for Singapore, `BTC-USD` for other coins. |
| **Liquidity** | 20-day average volume and traded value, Amihud illiquidity, and the spread floor set by the exchange's tick size. Position sizing caps a position at 5% of daily volume, flags anything above 1%, and shows the round-trip spread cost. |
| **Time range** | `1M` `3M` `6M` `1Y` `5Y`. Slices the series behind the charts, period statistics, tail risk, correlation, the simulation and the portfolio maths. It never changes the trend regime or the scores. |
| **Risk** | EWMA volatility next to the equal-weighted figure, and historical-simulation VaR and CVaR at 95% and 99%, one day and ten days, read straight from the asset's own worst days. |
| **Events** | The next earnings date and how many trading days away it is, the stock's typical and worst earnings-day move, the next ex-dividend date, and the loss a sized position would take if the price gapped by that worst move. |
| **Command palette** | `Ctrl/Cmd + K` finds any asset by ticker, name or sector and runs any command: switch view, change range, currency or mode, open the risk sandbox, copy the share link. |
| **Screener** | Filter by Decision Radar tier, asset class, market, sector and trend regime; each row shows its tier, score and any dividend trap. Tick up to three assets. No market data is ever typed in. |
| **Sector-aware scoring** | Corporates, financial companies and REITs are each scored on the measures that apply to them. A bank is never judged on EV/EBITDA. ETFs, indices and crypto have no accounts, so they have a trend regime and a Technical score but no Fundamental score. |
| **Derivation drawer** | Click any value to see its formula, raw inputs, numbered arithmetic and thresholds, then drill into the numbers it is built from. |
| **Guided and Pro modes** | Guided explains every metric in plain language. Pro is the same data at higher density, with extra rows (99% CVaR, the ten-day tail, the risk budget). |
| **News and forecast** | Three recent, de-duplicated headlines per asset with the tone of their wording, and a 30-day trend projection with its measured miss rate. Context only: neither moves a score. |
| **Risk sandbox** | Change account size, risk per trade, stop distance and position cap, and watch the position and a Monte Carlo fan respond. The fan resamples the asset's real days at today's volatility, and warns when an earnings release falls inside it. |
| **Telemetry bar** | Live crypto ticks, the macro regime with its three pillars, the market regime, USD/SGD, the US and Singapore 10-year yields and the age of the daily data, each labelled with its source and fallback state. |
| **Downloads, income and offline** | V6.0. The Leaderboard, the Portfolio tab and every history table download as CSV; the Portfolio tab shows the mix's dividend yield over the past year and a calendar of ex-dates; the site installs on a phone's home screen and opens offline with the last snapshot it loaded. |
| **Daily briefing** | Optional. After each scheduled refresh, a short Telegram message to one chat or several, in plain words: the market mood, a ⚡ block only when something happened, each bucket's tally ("4 heading up · 3 dipping") with its heading-up and heading-down names by 3-month relative strength, the next 30 days, and whether the run passed its checks. V6.0: earnings reactions, the day's alerts, the week in review on Sundays, and optional private alerts about your own holdings. |
| **News alerts** | V6.0, optional. An hourly watch sends a Telegram alert only when major news about a watchlist asset is confirmed by the market or by separately written headlines, or when the market itself falls hard. Most hours send nothing. |
| **Telegram agent** | Optional. Ask `/check D05`, `/compare AMD MU`, `/portfolio D05 40 BTC 60`, `/news AMD`, `/alerts`, `/status` or a plain-English question; every answer comes from the published snapshot. |
| **Agent-ready export** | `data/bot_context.json` on every run: each asset's trend regime, scores, relative strength, beta, EWMA volatility, latest move in σ, spread and Amihud, its Decision Radar (tier, score, trap, three horizons of stops), the regime and the three-pillar macro regime, the next 30 days and the day's triggers, under 64 KB, every number from the site's engines and every gap with its reason. |

The watchlist (30 assets):

| Class | Tickers |
|---|---|
| Crypto | `BTC-USD` `ETH-USD` `AVAX-USD` |
| US equities | `BLK` `SNDK` `MU` `AMD` `ORCL` `BRK-B` `TSLA` `CCJ` |
| Macro bellwethers (US-listed) | `XOM` oil · `NEM` gold mining · `WPM` precious-metals streaming · `BHP` (ADR) industrial metals · `WMT` the US consumer · `LLY` healthcare · `CAT` the industrial cycle |
| Singapore equities and REITs | `D05.SI` `U11.SI` `C6L.SI` `AJBU.SI` `A17U.SI` `J69U.SI` |
| ETFs | `VOO` (NYSE Arca) · `CSPX.L` (London, quoted in USD) |
| Indices | `^IXIC` `^GSPC` `^DJI` `^STI` |

The bellwethers were chosen so that the watchlist covers what the technology and Singapore names do not: energy, gold, metals, the consumer, defensive healthcare and capital spending. The comparison opens on `AMD`, `D05.SI` and `BTC-USD`: one corporate, one bank, one coin.

---

## Quick start

The site is plain HTML, CSS and ES modules. It needs a web server only because browsers do not load modules or workers from `file://`.

```bash
python -m http.server 8000
```

Then open `http://localhost:8000` for the workstation and `http://localhost:8000/tests/engines.test.html` for the test suite.

To refresh the market data yourself (optional; the committed snapshot works out of the box):

```bash
pip install -r scripts/requirements.txt
```

```bash
python scripts/fetch_fundamentals.py
```

To preview the Telegram briefing without sending anything, leave the two `TELEGRAM_*` variables unset: the command does nothing and exits 0. With them set it sends one message to each chat listed in `TELEGRAM_CHAT_ID`.

```bash
python scripts/fetch_fundamentals.py --notify
```

To run the same two gates that CI runs:

```bash
python -m unittest discover -s scripts -p "test_*.py"
```

```bash
python scripts/run_browser_tests.py --min-tests 100
```

The second command needs Chrome, Chromium or Edge installed. It uses only the Python standard library.

---

## Documentation

| Document | What it covers |
|---|---|
| [MAINTENANCE.md](MAINTENANCE.md) | **Start here to run it.** Setup and every optional secret, what runs when, what to do when the health check opens an issue, and the routine upkeep |
| [docs/architecture.md](docs/architecture.md) | Modules and folder structure, stateless design and URL parameters, the Web Worker, the time-range slicer, live feeds, the Derivation Tracer, numerical safety, accessibility, install and offline |
| [docs/data-pipeline.md](docs/data-pipeline.md) | The daily refresh, the snapshot schema, the price guard and backup prices, news de-duplication, the Prophet projection, the agent-ready export, changing the watchlist |
| [docs/methodology.md](docs/methodology.md) | The risk model, event risk, the market and macro regimes, the Decision Radar, market sensitivity, liquidity, trend regimes and their track record, crash replays, rotation, the five-year record, portfolio income, the mathematics |
| [docs/telegram.md](docs/telegram.md) | The daily briefing, the major-news and market-shock alerts, the private holdings alerts, and the Telegram agent's commands |
| [worker/README.md](worker/README.md) | Setting up the Telegram agent (a Cloudflare Worker): secrets, webhook, deploys, troubleshooting |
| [docs/testing.md](docs/testing.md) | Every workflow, the two test gates, the health check, Dependabot, deployment |
| [docs/design-notes.md](docs/design-notes.md) | Design decisions and known limitations, the version history, talking points |

---

## Disclaimer

QuantLens is a learning and portfolio project. Its outputs are produced by fixed rules applied to delayed, third-party data that may be incomplete or wrong. The projection is a trend extrapolation that has not beaten a no-change assumption in testing, and the backtest shows that no price-based readout here, the trend regime included, has predicted one- or three-month returns over the last four years. Crash replays use windows chosen after the fact. Risk figures describe the past and cannot anticipate a loss larger than any in their window. Nothing here is a recommendation to buy or sell any asset. Do your own research and consider your own circumstances before investing.
