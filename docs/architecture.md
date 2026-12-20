# Architecture

[README](../README.md) · [Architecture](architecture.md) · [Data pipeline](data-pipeline.md) · [Methodology](methodology.md) · [Telegram](telegram.md) · [Testing and CI](testing.md) · [Design notes](design-notes.md) · [Maintenance](../MAINTENANCE.md)

How the site is built: modules, state, the Web Worker, the time-range slicer, live feeds, the Derivation Tracer, numerical safety, accessibility, and (V6.0) installing it and opening it offline.

---

## Architecture

```mermaid
flowchart LR
  subgraph CI["GitHub Actions: daily at 22:30 UTC"]
    direction TB
    WL["scripts/watchlist.json"] --> PY["scripts/fetch_fundamentals.py"]
    YF[("Yahoo Finance: 5 years of closes, candles, dividends, earnings calendar, statements, RSS news, US 10Y, VIX9D, VIX, VIX3M")] --> PY
    MAS[("MAS: Singapore 10Y")] --> PY
    PY --> ML["VADER tone and Prophet projection"]
    ML -->|"sanitise and validate"| GATE{"Gate 1: unit tests. Gate 2: browser tests"}
    GATE -->|"pass: commit"| SNAP[("data/market_snapshot.json")]
    GATE -->|"fail"| KEEP["nothing committed, nothing deployed"]
    SNAP --> SIG["scripts/signals.mjs: the site's engines in Node"]
    SNAP --> BC["scripts/bot_context.mjs: data/bot_context.json"]
    GATE -.->|"status, pass or fail"| TG["--notify: daily briefing"]
    SIG --> TG
  end
  TG --> TELE[("Telegram Bot API: one message per chat")]

  subgraph WEB["Browser: static site on GitHub Pages"]
    direction TB
    SS["services/snapshotService"] --> MAIN["main.js"]
    MAIN --> ENG["engines on the main thread: technical, trendRegime, fundamental, risk, event, regime, factor, liquidity, correlation, positionSizer, crashReplay, rotation, sentiment, forecast"]
    MAIN -->|"postMessage"| WK["workers/mathWorker: monteCarlo, portfolio, backtest"]
    WK -->|"result, latest wins"| STORE["core/store"]
    ENG --> TM["TracedMetric objects"]
    LIVE["services/liveFeedService"] --> STORE
    STORE --> UI["ui: tabs, palette, matrix, leaderboard, portfolio, rotation, drawer, sandbox"]
    TM --> UI
    UI -->|"dispatch(action)"| STORE
    STORE -->|"history.replaceState"| URL["URL query string"]
    URL -->|"URLSearchParams at load"| STORE
  end

  SNAP --> SS
  BIN[("Binance public WebSocket and REST")] --> LIVE
  FX[("Frankfurter: ECB reference rate")] --> LIVE
```

### Principles

| Principle | How it is enforced |
|---|---|
| **One-way data flow** | UI events dispatch actions; a pure reducer produces the next state; subscribers re-render. UI modules never import each other. |
| **Engines are pure** | An engine takes a normalised asset and returns traced metrics. No DOM, no network, no clock, no global state (the event engine is given "now" as an argument). That is what lets the same file run on the main thread, in a worker, in Node for the briefing, and in the test page. |
| **Nothing is stored** | No `localStorage`, `sessionStorage`, cookies or IndexedDB. A reload starts from the URL plus the latest snapshot. A test asserts storage stays empty. Even the backtest is recomputed in the browser rather than saved. |
| **Heavy maths stays off the main thread** | Monte Carlo, the portfolio calculations and the five-year backtest run in a Web Worker. A slider drag never blocks a frame. |
| **Every number is traceable** | Engines cannot return a bare number: every output is a `TracedMetric` with its derivation attached. |
| **No silent failure** | Missing data becomes an `N/A` badge with a reason. A failed feed degrades to the next source and says so in the telemetry bar. |
| **Models state their own record** | The projection is never shown without how far it missed in its last test, and the trend regime is never shown without what followed it over the last four years. Neither is coloured as good or bad. |

### Folder structure

```
.github/workflows/update-market-data.yml   refresh, two test gates, deploy to Pages, Telegram briefing
scripts/watchlist.json                     the 30 assets to track
.github/workflows/sync-macro-calendar.yml  monthly: refresh the macro calendar, run both gates, open a pull request
.github/workflows/worker.yml               the Telegram agent's tests, on changes to worker/ or the export
.github/workflows/gemini-check.yml         weekly: ten golden questions to the agent's Gemini model (V5.2)
scripts/macro_calendar.json                FOMC decisions and minutes, US CPI releases, NYSE and SGX holidays and half days
scripts/sync_macro_calendar.py             the monthly calendar sync (Fed page, FRED, exchange_calendars, data.gov.sg)
scripts/fetch_fundamentals.py              prices, history, dividends, events, statements, news, yields,
                                           forecasts -> validated JSON; --notify sends the Telegram briefing;
                                           --bot-context writes data/bot_context.json; --stress adds the
                                           FRED pillars of the macro regime (V5.0)
scripts/signals.mjs                        runs the site's engines in Node.js for the briefing's signals
scripts/bot_context.mjs                    runs the site's engines in Node.js for the agent-ready export
scripts/test_fetch_fundamentals.py         182 unit tests for the pipeline (Gate 1)
scripts/test_sync_macro_calendar.py        26 unit tests for the calendar sync, offline (Gate 1)
scripts/test_decision_radar.py             30 unit tests for the FRED pillars, ES3.SI and the radar export (Gate 1)
scripts/run_browser_tests.py               headless Chrome/Edge runner for the test page (Gate 2)
scripts/requirements.txt                   yfinance, vaderSentiment, prophet (pipeline only)
scripts/requirements-calendar.txt          exchange_calendars, pinned (the monthly sync only)
data/market_snapshot.json                  schema v3 snapshot (committed)
data/bot_context.json                      compact agent-ready summary of the snapshot (committed with it)
index.html
styles/    tokens.css  layout.css  components.css  guided.css
src/main.js                                composition root: URL sync, caches, worker jobs, view switching
src/core/      store.js  precisionMath.js  derivationTracer.js
src/services/  snapshotService.js  liveFeedService.js  glossaryService.js  workerService.js
src/workers/   mathWorker.js
src/engines/   technicalEngine.js  trendRegimeEngine.js  fundamentalEngine.js  correlationEngine.js
               positionSizerEngine.js  monteCarloEngine.js  portfolioEngine.js  crashReplayEngine.js
               riskEngine.js  eventEngine.js  backtestEngine.js  macroCalendarEngine.js
               regimeEngine.js  factorEngine.js  liquidityEngine.js  rotationEngine.js
               sentimentEngine.js  forecastEngine.js  stressEngine.js  radarEngine.js
               radarRecordEngine.js  portfolioRadarEngine.js
src/ui/        telemetryBar.js  appTabs.js  commandPalette.js  screenerPanel.js
               comparisonMatrix.js  leaderboardView.js  portfolioSandbox.js  rotationView.js
               derivationDrawer.js  riskSandboxModal.js  regimeBanner.js
tests/engines.test.html                    415 browser-run tests in 63 suites, zero dependencies
worker/                                    the Telegram agent: a Cloudflare Worker, deployed by hand (V4.2)
  wrangler.toml  src/index.js  telegram.js  context.js  commands.js  plain.js  radar.js  tickers.js
  format.js  digest.js  prompt.js  gemini.js  numbers.js  answer.js   test/  141 node --test tests, no dependencies
  scripts/golden.mjs                       the weekly Gemini answer check (V5.2)
```

---

## Stateless by design

The page keeps **no state between visits**. There is no account, no cookie, no browser storage and no server session. Everything on screen is a pure function of two inputs:

```
view = f(URL query string, data/market_snapshot.json)
```

That one decision buys clean first loads, links that reproduce a view exactly, correct back/forward behaviour, nothing to migrate when the schema changes, and no privacy surface. It also shaped V3: the backtest is not stored in the snapshot or anywhere else. It is a deterministic function of the snapshot, so the worker recomputes it in about two seconds after each load.

### What lives where

| State | Where it lives | Survives a reload? | In a shared link? |
|---|---|---|---|
| Compared tickers, filters, currency, mode | URL | yes | yes |
| Active view, time range and rotation benchmark | URL | yes | yes |
| Portfolio weights (percentages) | URL | yes | yes |
| Account size, risk per trade, stop distance, position cap | memory only | no | **never** |
| Live prices, worker results (including the backtest), open drawer | memory only | no | no |

### URL parameters

| Parameter | Meaning | Values | Default (omitted from the URL) |
|---|---|---|---|
| `t` | Compared tickers, comma-separated, at most 3 | any watchlist ticker (`^GSPC` may be written `%5EGSPC`) | `AMD,D05.SI,BTC-USD` |
| `ccy` | Display, account and portfolio base currency | `USD` `SGD` | `USD` |
| `mode` | Explanation level | `guided` `pro` | `guided` |
| `view` | Active tab | `compare` `leaderboard` `portfolio` `rotation` | `compare` |
| `range` | Time range | `1m` `3m` `6m` `1y` `5y` | `1y` |
| `p` | Portfolio allocation as `TICKER:percent` pairs, at most 8 | `AMD:40,D05.SI:35,BTC-USD:25` | the compared assets at equal weights |
| `class` | Asset-class filter | `equity` `etf` `index` `crypto` | all |
| `mkt` | Market filter | `US` `SG` `UK` `CRYPTO` | all |
| `sector` | Sector filter | any sector in the snapshot | all |
| `trend` | Trend-regime filter | `uptrend` `extended` `pullback` `recovering` `downtrend` | all |
| `radar` | Decision Radar tier filter (V5.0) | `healthy` `neutral` `dead-money` | all |
| `rs` | Rotation benchmark | `spx` (the S&P 500 in USD) `own` (each asset's own market) | `spx` |

A link from before V3.3 may carry `verdict=buy`: it is ignored, and the rest of the view loads as it was.

Example: `?t=MU,AMD&ccy=SGD&mode=pro&view=portfolio&range=5y&p=MU:25,AMD:25,D05.SI:50`

How it works:

1. **Load.** `parseUrlState` reads `window.location.search` with `URLSearchParams` into the initial store state. Parsing is forgiving: values are case-insensitive, duplicates are removed, a fourth ticker is dropped, and anything malformed falls back to its default.
2. **Change.** After every view change the store calls `history.replaceState` with `serializeUrlState(state)`. Defaults are omitted, so the default view has no query string at all.
3. **Canonicalise.** Once the snapshot loads, tickers that are not on the watchlist are removed and the address bar is rewritten, so a stale or hand-edited link heals itself.
4. **Navigate.** A `popstate` listener re-reads the URL into the store.

Details worth noticing:

- `t` absent means "the default trio"; `t=` (empty) means "nothing selected". The two are distinguishable, so an emptied comparison survives a reload.
- **The portfolio is shared as percentages only.** `p=` can never reveal an amount of money, because no amount is ever entered: the maths needs only proportions.
- **Account size and risk settings are deliberately not in the URL.** A test asserts they are never serialised.
- Until a weight is changed, the portfolio simply follows the compared assets at equal weights and `p` stays out of the URL.

---

## Web Worker and portfolio maths

### Why a worker

A 1,000-path Monte Carlo run and a covariance matrix plus 2,000 sampled portfolios are tens of milliseconds each: fast, but not free when a slider fires them many times a second. Replaying the Technical score and the trend regime over five years for 30 assets is about two seconds of work. All three run in `src/workers/mathWorker.js`, a module worker that imports the very same engine files the tests import.

```mermaid
sequenceDiagram
  participant UI as Portfolio view
  participant S as Store
  participant R as Job runner
  participant W as mathWorker
  UI->>S: setPortfolioWeight (many times while dragging)
  S->>R: debounced: submit(job, key, payload)
  R->>S: computeStarted(key) - previous result stays, dimmed
  R->>W: postMessage(id, type, payload)
  UI->>S: another weight change
  S->>R: submit(job, key2, payload2) - queued, replaces any older queued run
  W-->>R: result for key
  R->>S: computeFinished(key) - ignored, key2 is now current
  R->>W: postMessage for key2
  W-->>R: result for key2
  R->>S: computeFinished(key2) - rendered
```

| Concern | Handling |
|---|---|
| **Stale replies** | Every request has a key built from its inputs. The reducer accepts a result only if its key is still the current one: **latest wins**, by construction rather than by timing. |
| **Queue build-up** | One run in flight per job; a newer request replaces whatever is queued. Seven slider events in a row produce one calculation. |
| **No worker available** | The service waits for the worker's `ready` message. If it never arrives, the same `handleRequest` function is loaded on the main thread. Results are identical; the status line says which path ran. |
| **A hung calculation** | Each request has a timeout and rejects with a readable message, which the view shows instead of a spinner that never ends. |
| **Payload size** | The page sends only what the engine reads (tickers, currencies, markets, sliced dates and closes), not whole asset records. |
| **Reproducibility** | The sample of alternative mixes is seeded from the assets and the time range, not from the weights, so the cloud stays put while a slider moves. |
| **The backtest** | Submitted once per snapshot, keyed by its `generatedAt`. Until it arrives the track-record row says it is being computed; it never blocks the rest of the page. |

### The mathematics (Modern Portfolio Theory)

Inputs: the assets' closes for the selected time range, the weights `w` (scaled to total 1), the base currency, and the risk-free rate.

1. **Choose the frequency.** If every asset trades in the same session, daily closes are used. If they close at different times (US, Singapore, London, crypto), **weekly closes** are used instead, Friday to Friday (see [weekly returns](methodology.md#weekly-returns-across-time-zones)). A portfolio of `AMD`, `D05.SI` and `BTC-USD` is therefore weekly.
2. **Align.** Keep only dates (or weeks) on which *every* asset has a close.
3. **Convert.** Prices in another currency are converted at **each day's** USD/SGD rate (five years of daily rates are in the snapshot, forward-filled over market holidays), so currency moves are part of the return. If no history is available, today's rate is used throughout and the trace says that currency moves are *not* included.
4. **Returns.** Simple returns `rₜ = Pₜ ÷ Pₜ₋₁ − 1`. Simple returns, not log returns, because simple returns add across assets: `Rp = Σ wᵢrᵢ` is exact.
5. **Shrink.** The sample covariance matrix `S` is pulled toward a constant-correlation target `F` (**Ledoit-Wolf**): `Σ = δF + (1 − δ)S`, with `δ` estimated from the data. See [the risk model](methodology.md#ledoit-wolf-shrinkage).
6. **Annualise.** `μ = mean(r) × k` and `Σ × k`, with `k` = 252 for daily returns (365 for a crypto-only portfolio) and 52 for weekly returns.
7. **Portfolio return:** `Rp = wᵀμ`
8. **Portfolio volatility:** `σp = √(wᵀΣw)`
9. **Sharpe ratio:** `(Rp − Rf) ÷ σp`, where `Rf` is the 10-year government yield of the base currency.
10. **Share of risk** of asset *i*: `wᵢ(Σw)ᵢ ÷ σp²`. The shares total 1. An asset with a third of the money can carry two thirds of the risk.
11. **Diversification ratio:** `Σ wᵢσᵢ ÷ σp`. Exactly 1 when mixing brings no benefit.

At least 15 overlapping returns are required; below that every statistic is `N/A` with the count found and the count needed. On `1M` and `3M` a mixed-session portfolio has too few weeks, so it falls back to daily returns and the trace says the cross-session correlations are understated.

**Alternative mixes.** The scatter draws 2,000 random long-only portfolios of the same assets (weights uniform on the simplex, from normalised exponentials, plus every single-asset portfolio and the equal-weight one) and marks yours, the highest Sharpe and the lowest volatility. "Apply" copies a marked mix into the allocation as whole percentages that total exactly 100.

**What this is not.** It is a description of the past window, not an optimiser to trust. The highest-Sharpe mix is whichever random mix happened to do best in hindsight; it leans on whatever rose most and usually changes when the time range changes. The view says so next to the button. A perfectly hedged portfolio (volatility indistinguishable from zero) reports Sharpe as `N/A` rather than a number in the millions.

**Risk-free rate.** USD uses the US 10-year Treasury yield (`^TNX`). SGD uses the Singapore 10-year benchmark from MAS; if MAS cannot be read, the previous value is kept for up to 10 days and labelled `stale`, and after that the US yield stands in, labelled `proxy`. The label follows the number into the Sharpe ratio's trace.

---

## The time-range slicer

`1M` `3M` `6M` `1Y` cut each series to the last 30, 91, 182 or 365 calendar days before its final candle. `5Y` reads the five-year close-only history instead: the last year of full candles joined to four older years of closes (about 1,255 sessions for a stock, 1,826 days for a coin; less for an asset listed more recently, such as `SNDK` since February 2025).

| Follows the range | Always uses the full year of candles |
|---|---|
| Price chart and its projection overlay | RSI, MACD, SMA, EMA, ATR |
| Period return, period volatility, maximum drawdown, position in the period range | 52-week range position |
| EWMA volatility, VaR and CVaR, and the position's VaR | Technical and Fundamental scores |
| Correlation between the compared assets, and the correlation haircut in position sizing | **The trend regime** |
| The volatility and the resampled days behind the Monte Carlo fan | Fundamentals |
| Every portfolio statistic | Events (they are dated, not windowed); crash replays and rotation (fixed windows) |

The split is deliberate. A 200-day moving average cannot be computed from 30 days, and an RSI seeded on a short window is a different number from the one everybody else quotes. So indicators keep their full warm-up and the trend regime is stable, while the things that are genuinely *about a period* move with it. And there is no OHLC data before the last year, so nothing that needs a high and a low (ATR, the stop) can use `5Y`.

One consequence worth knowing: because correlation follows the range, so does the correlation haircut, and therefore the suggested position sizes. A recent-window correlation is a legitimately different view of overlap, in the same way a risk model's answer depends on its look-back.

Short windows are allowed but labelled. Correlation needs 60 overlapping returns on `1Y` and `5Y` and 15 on a shorter range (15 weekly returns for a cross-session pair); volatility, the simulation and the portfolio also accept 15. A 95% VaR needs 100 returns and a 99% VaR 250, so on `1M` and `3M` they are `N/A` with that reason, and the 99% figures need `1Y` or `5Y`. Anything estimated from fewer than 40 observations says so in its trace ("a rough figure").

---

## Live feeds and their fallbacks

Both feeds are public and need no key. Neither can break the page.

| Feed | Chain | What the user is told |
|---|---|---|
| **Crypto price** | Binance WebSocket → Binance REST every 20 s → last daily close from the snapshot | "Live · Binance", "Delayed · Binance REST", or "Offline · showing last close" |
| **USD/SGD** | `api.frankfurter.dev` → `api.frankfurter.app` → rate stored in the snapshot | "ECB reference · date" or "snapshot · date" |

- The WebSocket reconnects with exponential backoff and jitter, alternates between two hosts, restarts if silent for 20 seconds, and pauses while the tab is in the background.
- **Live ticks never feed an indicator.** RSI, MACD and every other indicator use completed daily candles, so a reading can always be reproduced. A live tick changes only the displayed price and the entry price used for sizing.
- Frankfurter serves the European Central Bank's daily reference rate. The interface labels it as a reference rate, not a live quote.
- `api.frankfurter.app` now redirects to `.dev` without CORS headers, so browsers block it. It is kept as the second attempt; `.dev` is tried first.

---

## The Derivation Tracer

Most dashboards output a number and ask for trust. QuantLens makes the derivation part of the data model: an engine cannot return a bare number.

### The contract

```jsonc
{
  "id": "rsi14",
  "label": "RSI (14)",
  "value": 60.9028,              // finite number, or a label such as "Uptrend", or null
  "unit": "index",               // index | ratio | pct | currency | score | shares | label | days
  "status": "ok",                // ok | na
  "naReason": null,              // plain-English reason when status is "na"
  "tone": "healthy",             // healthy | neutral | caution | risky | null
  "meta": {},
  "trace": {
    "formula": "RSI = 100 − 100 ÷ (1 + RS), RS = average gain ÷ average loss ...",
    "rawInputs": [
      { "name": "Previous average gain", "value": 2.6355, "unit": "USD",
        "source": "Wilder average up to the previous session", "asOf": "2026-11-12" }
    ],
    "steps": [
      { "n": 1, "description": "Today's price change", "expression": "356.27 − 354.88", "result": 1.39 },
      { "n": 6, "description": "Convert to the 0 – 100 index", "expression": "100 − 100 ÷ (1 + 1.5577)", "result": 60.9028 }
    ],
    "interpretation": {
      "summary": "Healthy upward momentum that is not yet overheated.",
      "thresholds": [{ "range": "70 – 80", "label": "Overbought", "tone": "caution" }],
      "caveat": "RSI can stay overbought for weeks in a strong uptrend."
    },
    "dependsOn": []                // ids of the metrics this one is built from
  }
}
```

### What the contract guarantees

1. **A non-finite value cannot reach the screen.** `traced()` converts `NaN`, `Infinity`, `null` or `undefined` into an `N/A` metric with a reason. There is no code path from bad arithmetic to the text "NaN".
2. **The steps use the real numbers.** Each step's `expression` is built from the values the engine actually used, so the arithmetic in the drawer can be redone on a calculator and will match.
3. **Every input names its source and date**, down to the snapshot field or the upstream metric.
4. **`N/A` is always explained.** "Not meaningful for banks: interest is their core business..." or "At least 250 daily returns are needed for a 99% figure; choose 1Y or 5Y" rather than a blank.
5. **The contract is machine-checked.** `validateTrace()` verifies the shape of a metric. The test suite runs it over every metric of every asset in the real snapshot, for every time range, including the risk, event and backtest metrics.
6. **It survives the worker boundary.** A traced metric is plain data, so one computed in the worker is cloned back and opens in the drawer like any other.

### Drill-down through `dependsOn`

`dependsOn` turns isolated explanations into a graph. The drawer renders each child as a link and keeps a breadcrumb, so a trend regime or a score can be followed down to raw closing prices:

```mermaid
flowchart TD
  V["Trend regime: Uptrend"] --> TI["SMA 200, EMA 20, EMA 50, RSI 14"]
  V -.-> BT["What followed: the regime track record, split by VIX regime"]
  T["Technical score"] --> TR["Trend score"]
  T --> MS["MACD score"]
  T --> RS["RSI score"]
  T --> RG["52-week position score"]
  TR --> SMA["SMA 200, EMA 20, EMA 50"]
  MS --> MACD["MACD"] --> EMA["EMA 12, EMA 26"]
  F["Fundamental score"] --> R1["EV/EBITDA, margins, FCF yield, D/E, ROE, P/E"]
  R1 --> RAW["reported figures in the snapshot"]
  PS["Suggested position size"] --> SL["Stop-loss"] --> ATR["ATR 14"]
  PS --> HC["Correlation haircut"] --> CP["pairwise correlations, weekly across sessions"]
  PV95["Position VaR 95%"] --> PS
  PV95 --> VAR["VaR 95%: the window's actual returns"]
  GR["Gap risk"] --> PS
  GR --> EM["Earnings-day move"] --> NE["past earnings dates and closes"]
  SH["Sharpe ratio"] --> PR["Portfolio return"]
  SH --> PVOL["Portfolio volatility"] --> LW["Ledoit-Wolf shrinkage"]
  SH --> RF["Risk-free rate"]
  FP["30-day projection"] --> FB["Projection track record"]
```

The views and the drawer never reference each other. A view dispatches `openTrace(ticker, metricId)`; the drawer reads `store.drawer` and asks for the trace index. Any of them could be replaced without touching the others.

---

## Numerical safety

`src/core/precisionMath.js` is the only place arithmetic is allowed to fail, and it fails by returning `null`:

| Hazard | Guard |
|---|---|
| Division by zero or by a denominator below `1e-12` | `safeDiv` returns `null` |
| `NaN`, `Infinity`, strings or `undefined` as operands | every `safe*` function returns `null` |
| `sqrt` of a negative, `ln` of zero or a negative | `null` |
| Overflow (for example `1e200 × 1e200`) | `null` |
| Binary rounding drift (`1.005` rounding to `1.00`) | `roundTo` nudges by one ulp: `1.005 → 1.01` |
| Rounding a stake *up* past the risk budget | `floorToStep` always rounds down to a tradable lot |
| Statistics on empty or contaminated arrays | `null` |
| A perfectly hedged portfolio whose volatility is rounding noise | Volatility is judged relative to the assets' own; Sharpe and the diversification ratio become `N/A` |
| A shrunk covariance matrix that is not exactly symmetric | The upper triangle is computed and mirrored, so `Σᵢⱼ = Σⱼᵢ` to the last bit |
| A shrinkage intensity outside `[0, 1]`, or a target identical to the sample | `δ` is clamped, and set to 0 when there is nothing to shrink toward |
| Printing a missing value | formatters return `"N/A"` |

`null` then propagates upward until a tracer turns it into an `N/A` metric with a reason.

---

## Install and offline (V6.0)

QuantLens can be installed on a phone's home screen and opens without a connection.

- **Install.** `manifest.webmanifest` gives the name, the colours and four icons (192 and 512 px, a maskable 512 px for Android, a 180 px Apple touch icon), all drawn from the favicon. On Android, Chrome offers *Install app*; on an iPhone, Safari's *Share → Add to Home Screen*. It opens full screen, without the browser's bars.
- **Offline.** `sw.js`, a service worker, is **network first, always**: online, every file comes from the server exactly as before, so the snapshot is never older than the site's. Each successful same-origin request is also kept in one cache (`quantlens-v6.0`); when the network fails, the cached copy is served and a notice says so, while the page's own age labels say how old that snapshot is. After the first load the page posts the list of files it used, so the very next visit already works offline.
- **What is never cached:** anything from another origin (the live Binance prices, the hourly news file and the alert log on raw.githubusercontent.com). The site stores nothing a visitor types, because it has no such thing to store.
- A new version of `sw.js` replaces the cache. To clear it by hand: the browser's site settings → *Clear data*.

## Accessibility and responsive design

V6.0: Gate 2 opens the real site at **375, 768 and 1280 px** and goes through all five views at each width: every view must render, no view may widen the page past the screen, and no script error may be raised; at 375 px a derivation must open as a sheet that fits and close again. Those tests found, and V6.0 fixes, screen-reader labels in the top bar that stretched a phone's page to 836 px, and comparison values that spilled out of their columns on a 375 px screen. On CI's Linux fonts, about 7% wider than Windows', they also found the leaderboard widening the page at 375 and 1280 px: its column tiers were chosen by width alone. The leaderboard now also measures itself after each render and resize: while the table is wider than the view it holds back the widest tier, then the next (those columns stay in each row's "+" details), then lets its headings wrap, and only as a last resort scrolls inside the view.

- **Semantics.** Real tables with row and column headers, native `<dialog>` for both modals (focus trap, Escape and focus return handled by the browser), `<fieldset>` radio groups for the switches and the time range, and every value a real `<button>` with a spoken label such as "RSI (14) for AMD: 60.9, healthy. Show how it is calculated."
- **Tabs.** The view switcher is a WAI-ARIA tablist with automatic activation: arrow keys, Home and End move between tabs, and each tab controls a labelled tab panel.
- **Command palette.** The combobox pattern with a listbox popup. Focus never leaves the text box; the highlighted option is exposed through `aria-activedescendant`, results are grouped and labelled, and the number of results is announced in a polite live region. There is exactly one tab stop.
- **Sortable table.** Column headers are buttons and the current order is exposed with `aria-sort`.
- **Never colour alone.** Tone is a shape plus a colour (circle, ring, triangle, diamond) with a text equivalent. The projection is dotted as well as labelled. Event warnings carry a symbol and words, not just an amber tint. Every chart has a text summary; the fan chart and the scatter have table or text twins.
- **Keyboard.** Focus moves into the drawer on open and returns to the triggering cell on close. The simulation chart can be read with the arrow keys.
- **Motion and contrast.** `prefers-reduced-motion` is respected; light and dark themes follow the operating system; a `forced-colors` block supports Windows High Contrast.

| Width | Layout |
|---|---|
| ≥ 1280px | Screener, workspace, and a drawer that pushes the workspace so the columns stay visible |
| 1024 – 1279px | Screener and workspace; the drawer slides over |
| 768 – 1023px | Screener collapses into a panel above the workspace |
| < 768px | Telemetry becomes a scrolling strip; the tab bar scrolls with the page; a sticky label column plus three value columns with no horizontal scroll; the drawer becomes an 85%-height bottom sheet; the palette becomes a top sheet |

The leaderboard and the portfolio sandbox adapt to **their own width** with CSS container queries, not the viewport's. With the screener beside it and the drawer open, a 1440px window can leave the leaderboard under 700px; it shows the columns that fit and folds the rest into a details row instead of scrolling sideways.
