# The data pipeline

[README](../README.md) · [Architecture](architecture.md) · [Data pipeline](data-pipeline.md) · [Methodology](methodology.md) · [Telegram](telegram.md) · [Testing and CI](testing.md) · [Design notes](design-notes.md) · [Maintenance](../MAINTENANCE.md)

Where the numbers come from: the daily refresh, the snapshot schema, (V6.0) the price-glitch guard and backup prices, news de-duplication, the Prophet projection, the agent-ready export, and changing the watchlist.

---

## The data pipeline

One Python script, run once a day by GitHub Actions, produces one JSON file. The browser never calls Yahoo Finance.

```mermaid
flowchart TD
  CRON["daily schedule or manual run"] --> FETCH["per ticker: 5 years of daily prices, dividends and statements"]
  FETCH --> SPLIT["split: last 365 days as full candles, older days as closes only"]
  SPLIT --> EACH{"fetched within its deadline?"}
  EACH -->|"yes"| FRESH["status: fresh"]
  EACH -->|"no"| CARRY["keep previous entry, status: stale"]
  FRESH --> EV["stocks: event calendar and past earnings dates, each timed against the exchange's hours"]
  CARRY --> EV
  EV --> NEWS["RSS headlines: de-duplicate, score tone"]
  NEWS --> MACRO["US 10Y, SG 10Y, five years of USD/SGD, five years of VIX9D, VIX and VIX3M"]
  MACRO --> BENCH["ES3.SI: five years of the STI ETF, the radar's SGX benchmark (V5.0)"]
  BENCH --> FC["Prophet: projection and 30-day backtest, in a process pool"]
  FC --> HALF{"more than half the watchlist not fresh?"}
  HALF -->|"yes"| ABORT["exit 1: nothing written"]
  HALF -->|"no"| VALID{"schema v3 valid?"}
  VALID -->|"no"| ABORT
  VALID -->|"yes"| WRITE["atomic write of market_snapshot.json"]
  WRITE --> STRESS["--stress: credit and rates pillars from FRED (V5.0), never fails the run"]
  STRESS --> G["two test gates, then commit and deploy"]
  ABORT --> KEEP["site keeps serving yesterday's snapshot"]
```

### Being a polite, bounded client

| Concern | Handling |
|---|---|
| **Rate limits** | A randomised 0.5 to 1.0 second pause between tickers. Three consecutive rate-limited tickers stop the run early; what remains is carried over from yesterday. |
| **A hung request** | Every request has a 10-second timeout and every ticker a hard 45-second deadline (prices and statements), 15 seconds for news, 15 for a stock's event calendar, 30 for each macro series. |
| **A slow day** | A 12-minute time budget for the whole fetch. Past it, remaining tickers are carried over rather than risking the job's limit. |
| **Flaky source** | Up to 3 attempts per call with exponential backoff and jitter, never past the ticker's deadline. |
| **Partial failure** | A failed asset keeps its previous entry, marked `stale`. Failed news, a failed event calendar or a failed forecast keeps the previous block, marked `stale`. If more than half the watchlist is not fresh, or validation fails, nothing is written. |
| **Fewer calls than it looks** | Five years of prices and the dividend history come from **one** history request per ticker; the candles, the older closes and the dividends are all cut from it. ETFs, indices and crypto skip the statements and the event calendar. |

A full run for the 30-asset watchlist takes about two minutes, most of it network time; the 60 model fits (a projection and a backtest per asset) take about 15 seconds. The snapshot is 1.8 MB, 0.46 MB gzipped as GitHub Pages serves it; the five years of VIX history add about 50 KB.

### Data hygiene

| Concern | Handling |
|---|---|
| **`NaN` and `Infinity`** | `clean_number` converts anything that is not a finite number to `null`. The JSON encoder runs with `allow_nan=False` as a backstop. |
| **In-progress sessions** | A candle dated today is kept only after that market's close, in the exchange's own time zone (New York 16:00, or 13:00 on the US half days in the macro calendar; Singapore 17:00, or 12:00 on SGX half days; London 16:30; plus 20 minutes). The VIX closes follow the same rule; the current UTC day is always dropped for crypto. |
| **Assets without accounts** | ETFs, indices and crypto get no statements request at all (fewer calls, nothing to misread). Their fundamentals are `null`, except crypto's market cap and an ETF's trailing distribution yield, kept for context. |
| **Implausible Price-to-Book** | If Yahoo's P/B differs from market cap ÷ book equity by more than a factor of two (same currency only), the computed value is used and logged. Yahoo has reported Berkshire Hathaway B at 0.001; the check corrects it to about 1.6. |
| **Bad ticks** | High and low are repaired so that `high ≥ max(open, close)` and `low ≤ min(open, close)`; rows with missing prices are dropped. |
| **Period consistency** | Revenue, operating income, EBIT, EBITDA and net income are all taken from the *same* period. Trailing twelve months is preferred. |
| **Gaps in statements** | A TTM figure is summed only from contiguous quarters (or halves, for semi-annual reporters). A missing quarter is never mistaken for semi-annual reporting, and an implausible sum is rejected; the latest fiscal year is used instead and labelled, for example `FY2025`. |
| **Unit traps** | Dividend yield and Debt/Equity are computed from raw values because the provider's own fields change units between versions. |
| **Wrong definitions** | Free cash flow comes from the cash-flow statement (operating cash flow minus capex). The provider's "levered FCF" summary field is not used. |
| **A broken join** | The older closes must end before the first candle, with no gap of more than 10 days at the join, so a provider hiccup cannot glue two unrelated stretches of history together. |
| **Earnings times** | Yahoo stamps releases in New York time. Each one is converted to the exchange's own time zone and classified against its session (US 9:30 to 16:00, SGX 9:00 to 17:00, London 8:00 to 16:30) as `before-open`, `during-session` or `after-close`. A stamp of exactly midnight means Yahoo does not know the time, and is stored as `unknown` rather than guessed. |
| **Atomic write** | The file is written to a temporary path and renamed, so a crash cannot leave a half-written snapshot. |

### Snapshot schema v3 (`data/market_snapshot.json`)

```jsonc
{
  "schemaVersion": 3,
  "generatedAt": "2026-11-21T11:18:28Z",
  "fx": {
    "base": "USD", "quote": "SGD", "rate": 1.29, "asOf": "2026-11-21",
    "series": [["2021-11-22", 1.36219]]            // five years of daily closes, for portfolio maths
  },
  "macro": {
    "riskFree": {
      "USD": { "name": "US 10-year Treasury yield", "symbol": "^TNX", "yield": 0.04912,
               "asOf": "2026-11-20", "source": "yahoo", "status": "fresh" },
      "SGD": { "name": "Singapore 10-year SGS benchmark yield", "symbol": null, "yield": 0.0227,
               "asOf": "2026-11-20", "source": "mas", "status": "fresh" }   // fresh | stale | proxy | unavailable
    },
    "regime": {                          // V3.1, optional: the VIX term structure
      "status": "fresh",                 // fresh | stale (kept up to 5 days) | unavailable
      "asOf": "2026-11-20", "source": "yahoo",
      "symbols": { "short": "^VIX9D", "mid": "^VIX", "long": "^VIX3M" },
      "levels": { "vix9d": 40.72, "vix": 35.89, "vix3m": 30.94 },
      "slope": -4.95,                    // VIX3M − VIX, points: negative means inverted
      "ratio": 1.159987,                 // VIX ÷ VIX3M
      "frontRatio": 1.134578,            // VIX9D ÷ VIX
      "state": "stressed",               // normal | elevated | stressed
      "inverted": true, "invertedStreak": 4,
      "rules": { "elevatedLevel": 20.0, "elevatedRatio": 0.95, "invertedRatio": 1.0 },
      "historyFields": ["date", "vix9d", "vix", "vix3m"],
      "history": [["2021-11-22", 16.06, 19.17, 22.63]],   // five years of daily closes, about 1,255 rows
      "note": null
    },
    "stress": {                          // V5.0, optional: the three-pillar macro regime (the --stress step)
      "status": "fresh",                 // fresh | partial | vix-only | unavailable
      "state": "Cautious", "flags": 1, "active": 3, "multiplier": 1.15,
      "pillars": {
        "volatility": { "status": "fresh", "flag": true, "value": 1.16, "source": "yahoo", "series": "^VIX / ^VIX3M", … },
        "credit": { "status": "fresh", "flag": false, "value": 0.0312, "change": 0.0021, "from": "2026-10-22", "series": "BAMLH0A0HYM2", … },
        "rates": { "status": "fresh", "flag": false, "value": 0.0055, "change": 0.0012, "twoYearChange": -0.0008, "series": "T10Y2Y", … }
      },
      "rules": { "volRatio": 1.0, "creditLevel": 0.045, "creditWidening": 0.005, "ratesInverted": 0.0, "ratesSteepening": 0.0035, "window": 20 },
      "multipliers": { "Calm": 1.0, "Cautious": 1.15, "Stressed": 1.35 }, "note": null
    }
  },
  "benchmarks": {                        // V5.0, optional: benchmarks that are not in the watchlist
    "ES3.SI": { "name": "SPDR Straits Times Index ETF", "market": "SG", "currency": "SGD", "status": "fresh",
                "asOf": "2026-11-20", "series": [["2025-11-21", 4.92]] }   // a year of adjusted closes
  },
  "candleFields": ["date", "open", "high", "low", "close", "volume"],
  "historyFields": ["date", "close"],
  "forecastFields": ["date", "yhat", "lower", "upper"],
  "assets": [
    {
      "ticker": "AMD", "name": "Advanced Micro Devices, Inc.",
      "assetClass": "equity",            // equity | etf | index | crypto
      "market": "US",                    // US | SG | UK | CRYPTO
      "currency": "USD", "financialCurrency": "USD",
      "sector": "Technology", "industry": "Semiconductors",
      "scoringProfile": "CORPORATE",     // CORPORATE | FINANCIAL | REIT (equities) | ETF | INDEX | CRYPTO
      "lotSize": 1, "binanceSymbol": null,
      "status": "fresh", "statusNote": null,
      "fundamentalsPeriod": "TTM",       // TTM | FY2025
      "quote": { "lastClose": 424.39, "previousClose": 489.19, "asOf": "2026-11-20" },
      "fundamentals": { "marketCap": 0, "enterpriseValue": 0, "ebitda": null, "totalRevenue": 0 /* ... */ },
      "candles": [["2025-11-21", 208.81, 208.83, 195.0, 203.78, 67421100]],   // the last 365 days
      "history": [["2021-11-22", 152.52]],                                     // older closes, up to 2,000 rows
      "dividends": [],                   // [exDate, amount] per payment, e.g. D05.SI: ["2026-11-13", 0.81]
      "events": {
        "status": "fresh",               // fresh | stale | unavailable (ETFs, indices, crypto)
        "fetchedAt": "2026-11-21T11:18:28Z",
        "nextEarnings": { "date": "2027-02-02", "dateTo": "2027-02-03", "timing": "after-close" },
        "nextExDividend": null,          // { "date": "…" } when Yahoo lists one
        "earnings": [{ "date": "2026-11-03", "timing": "after-close" }],     // newest first, up to 30
        "note": null
      },
      "news": {
        "status": "fresh",               // fresh | stale | unavailable
        "fetchedAt": "2026-11-21T11:18:28Z",
        "headlineCount": 15, "clusterCount": 15, "newestAt": "2026-11-21T10:07:29Z",
        "sentiment": { "compound": 0.1204, "label": "positive", "basis": 3 },
        "clusters": [                    // the three most recent stories, each scored
          { "title": "…", "link": "https://…", "publishedAt": "2026-11-21T10:07:29Z",
            "firstSeenAt": "2026-11-21T10:07:29Z", "duplicates": 0,
            "scores": { "compound": -0.2732, "pos": 0, "neu": 0.826, "neg": 0.174 }, "label": "negative" }
        ],
        "note": null
      },
      "forecast": {
        "status": "fresh",               // fresh | stale | unavailable
        "model": "prophet", "modelVersion": "1.5.0",
        "config": { "target": "log(close)", "weeklySeasonality": true, "yearlySeasonality": false,
                    "mcmcSamples": 0, "intervalWidth": 0.8, "uncertaintySamples": 300,
                    "changepointRange": 0.8, "anchor": "last close" },
        "trainedOn": { "from": "2025-11-21", "to": "2026-11-20", "observations": 251 },
        "horizon": { "calendarDays": 30, "points": 20, "weekdaysOnly": true },
        "backtest": { "holdoutDays": 30, "holdoutPoints": 22, "mape": 0.174445, "naiveMape": 0.106779,
                      "endError": 0.480428, "directionCorrect": false, "coverage": 0.2727 },
        "points": [["2026-11-23", 425.0254, 386.0707, 466.3971]],
        "note": null
      }
    }
  ]
}
```

Rules, enforced by the script and re-checked in the browser by `snapshotService.js`:

- A missing value is `null`. It is never `NaN`, `Infinity`, a string, or a stand-in `0`.
- `marketCap` and `enterpriseValue` are in the trading `currency`; statement items are in `financialCurrency`. Ratios, yields and errors are decimals (`0.171` is 17.1%).
- Candles and history are ascending, unique, split- and dividend-adjusted, completed sessions only. Candles cover the last 365 days (at least 200 rows); history holds the older closes, at most 2,000 rows, and ends before the first candle with no gap over 10 days.
- Dividends are ascending `[exDate, amount]` pairs with positive amounts. Event dates are ISO dates; `timing` is one of the four classes above.
- The browser accepts schema v1, v2 and v3. An older file simply has no history, dividends, events, news, forecast, yields or FX history (depending on its version), and everything that needs them reports `N/A` with the reason.
- `macro.regime` is an optional V3.1 block, so a snapshot written before it still validates. When present it must add up: the ratios must follow from the levels, the history must end with them, and the state must be what the stored rules give for those levels.
- `macro.stress` and `benchmarks` are optional V5.0 blocks. The validator recounts the stress state from the pillars' flags and the stored rules, and rejects a benchmark series that is not ascending, unique and positive. FRED values are stored as fractions (`0.045` is 4.5%).
- An invalid asset is dropped with a visible warning and the rest still load. A malformed `history`, `dividends`, `events`, `news`, `forecast` or `macro` block is treated as unavailable without dropping the asset. An invalid document as a whole shows an error with a retry button.

---

## Price guard and backup prices (V6.0)

Two protections for the closes everything else is computed from.

### The price-glitch guard

A data provider occasionally prints a wrong close: a price ten times too high for one day, or a stale or partial value at the end of the series. One such print would fire a big-move trigger, a trend flip, a Dead Money crossing and a private stop alert. `guard_glitches()` checks every asset's candles before anything is computed:

- **The limit** for one day's move is the larger of a floor for the asset class (35% for a stock, 20% for an ETF, 15% for an index, 45% for a coin) and eight robust standard deviations of that asset's own daily moves: `exp(8 × 1.4826 × median |log return| over the last 253 closes) − 1`. The median makes it immune to the very spikes it looks for.
- **A spike that comes straight back is dropped:** a move beyond the limit, followed by a move back beyond the limit in the opposite direction, that leaves the price within a third of the limit of where it started. Each comparison is against the last close kept.
- **A last close beyond the limit is held back** until the next session confirms it: the asset keeps its previous close for one day. A genuine crash is accepted a day later; a bad print never fires an alert.
- What the guard did is logged and written into the asset's `statusNote` ("Price guard: held back the close of 18 Dec 2026 (x, −55.0%) until the next session confirms it"), which the site shows beside the price.

On the committed five years it changes nothing on any of the 30 assets: Oracle's biggest genuine day sits just inside its 36% limit, the Nasdaq's 12% inside 15%.

### Backup prices when Yahoo fails

When Yahoo cannot be reached for an asset, the run used to carry the previous snapshot's entry over unchanged. Now two kinds of asset can still move on:

| Assets | Backup | Where it runs |
|---|---|---|
| `BTC-USD` `ETH-USD` `AVAX-USD` | Binance's public market-data host (`data-api.binance.vision`, daily candles in USDT, completed UTC days only, quote volume) | inside the fetch step |
| `^GSPC` `^IXIC` `^DJI` | FRED's `SP500`, `NASDAQCOM` and `DJIA` series (closes only) | a separate `--backfill` step, so the FRED key never reaches the step that runs third-party data code |

A backup is used only when it **agrees with the previous snapshot** on the days both have (within 2% for coins, since USDT is not exactly USD, and 0.5% for indices), when it adds at least one newer close, and when the last stored candle is at most 60 days old. The new closes go through the price guard like any others. The asset stays `stale`, its `statusNote` names the source ("Yahoo could not be reached (HTTP 500): 2 newer closes to 19 Dec 2026 came from Binance (BTCUSDT, in USDT); everything else is carried over from the snapshot of 17 Dec 2026"), and the quote moves to the newest close. Stocks, ETFs and the STI (FRED has no STI series) have no free backup and are carried over as before.

`python scripts/fetch_fundamentals.py --backfill` patches a committed snapshot in place: only stale US indices whose entry is still a carry-over, only when `FRED_API_KEY` is set, and only if the patched snapshot validates. It always exits 0.

## News de-duplication and headline tone

### The problem

A wire story is syndicated. The same headline can arrive from several outlets with a changed word or a different suffix, and a naive "three latest headlines" list ends up as one story three times, with its tone counted three times.

### The rule

For each ticker the script reads Yahoo Finance's public RSS feed, keeps the **15 most recent headlines**, and groups them into stories:

1. **Normalise** each title: lower-case, strip punctuation, collapse whitespace.
2. Walk the headlines **oldest first**.
3. A headline joins an existing story when **both** hold:
   - `difflib.SequenceMatcher(...).ratio() ≥ 0.85` against the story's *first* title, and
   - it was published **strictly less than 24 hours** after the story's most recent member.
4. Otherwise it starts a new story.
5. The **three most recent stories** are stored and scored. Each records how many syndicated copies were folded into it.

Why those two conditions:

- **Compare with the first title, not the latest.** Comparing with the latest lets a story drift: A resembles B, B resembles C, and soon A and D are "the same" with nothing in common. Anchoring to the first title stops that chain.
- **A rolling 24-hour window, measured from the latest member.** A story that keeps being re-syndicated stays one story; the same headline a week later ("Apple reports earnings") is a new event, not a duplicate.
- **Standard library only.** `difflib` needs no model download and gives the same answer on every runner.

The boundaries are tested exactly: a ratio of 0.85 merges and just under does not; 23 h 59 m merges and 24 h 00 m does not.

### Tone

Each stored story's headline is scored with **VADER** (`vaderSentiment` 3.3.2, pinned). The asset's *headline tone* is the mean compound score of its scored stories, labelled positive at `≥ +0.05`, negative at `≤ −0.05`, neutral in between. The browser recomputes the mean from the stored scores and shows the arithmetic.

### Limits, stated in the trace

- VADER is a general-purpose word list. It does not know that "beats estimates" is good or "cuts guidance" is bad, and many financial headlines score exactly zero.
- It reads headlines only, never article bodies, and three stories is a small sample.
- Coverage is uneven: US large caps have fresh news daily, some Singapore names have headlines that are weeks old. Those are marked `stale` (newest older than 7 days) and shown in neutral tone with "old headlines".
- Live feeds are mostly unique already. In the 21 November 2026 snapshot, 384 headlines formed 382 stories. The boundaries themselves are established by tests rather than by the day's data.
- Two feeds are empty: Yahoo publishes no headlines for `^STI` or `CSPX.L`, so those assets show "no recent headlines" rather than borrowing another symbol's news.
- **Tone is context only. It is not an input to any score or to the trend regime.**

Headlines are rendered as links only when they are `http(s)` URLs, open in a new tab with `rel="noopener noreferrer"`, and pass through the same HTML escaping as every other dynamic string.

---

## Prophet forecasting and its limits

### What is fitted

| Choice | Value | Why |
|---|---|---|
| Model | Prophet 1.5.0 (pinned) | Fits on a GitHub runner in a fraction of a second per series |
| Target | `log(close)` | Projections can never go negative, and moves are proportional |
| Training data | The asset's last year of daily closes | The same candles the indicators use. The five-year history is not used for fitting: that would change the model, and nothing suggests a longer trend fit would do better at one month |
| Seasonality | Weekly only; yearly off, daily off | One year of data cannot identify a yearly cycle. Fitting one would be inventing it |
| Uncertainty | `mcmc_samples = 0`, 300 simulated trend paths, 80% interval | MAP estimation keeps a full run in seconds rather than minutes |
| Changepoints | Default range (first 80% of history) | Tested against 0.95: no setting won across holdout windows, and 0.95 produced extreme projections |
| Horizon | **30 calendar days** for every asset | Stocks get the weekdays in that span (about 20 to 22 points), crypto gets all 30 |
| Anchoring | The projection starts at the last actual close | Removes the level gap between the fitted trend and today's price |
| Speed | A process pool of 2, per-fit timeout, overall budget | 60 fits in about 15 seconds; an unfinished fit keeps yesterday's projection, marked `stale` |

### Every forecast carries its own backtest

For each asset the script hides the last 30 calendar days, fits the same model on what is left, projects forward, and compares with what actually happened. Four numbers are stored beside the projection:

| Measure | Meaning |
|---|---|
| `mape` | The model's mean absolute percentage error over the hidden month: the **miss rate** shown in the matrix |
| `naiveMape` | The error of assuming the price would not move at all |
| `directionCorrect` | Whether the model called the direction of the month |
| `coverage` | The share of hidden days that fell inside the model's 80% band |

### What the backtests say

Measured across three separate 30-day holdout windows and the first 12 assets while building the pipeline: model mean error **about 5.3%**; "no change" mean error **about 4.4%**.

In the 30-asset snapshot of 21 November 2026, a month that ended in a sharp sell-off:

- Mean miss **10.1%** against **8.8%** for assuming no change.
- The model beat "no change" for **11 of 30** assets.
- It called the direction correctly for **13 of 30**: worse than a coin.
- Its 80% band contained the actual price on **37%** of days. The band is far too narrow when markets turn.

**The honest summary: over one month, this model does not beat assuming the price stays where it is.** That is the expected result for a trend-extrapolating model on liquid assets, and it is why the feature is built the way it is:

- The projection is drawn as a **dotted** line inside a shaded band, visibly different from the solid price line, with a legend.
- The row beneath it is the **forecast miss rate**, with the "no change" error next to it and, when the model was worse, the words "the model added nothing".
- When an earnings release falls inside the 30 days, the row says the projection knows nothing about it.
- The projection is **never coloured** as good or bad and **never enters a score or the trend regime**.
- The trace states that the model sees only past prices: no earnings, no news, no rates.

It earns its place as a teaching device: a visible, quantified example of why a confident-looking line on a chart deserves suspicion.

### Other limitations

- One holdout window per day: the backtest itself is a small sample and moves from day to day.
- Prophet assumes smooth trend changes; it cannot represent gaps, earnings jumps or regime breaks.
- A projection can be up to a day old, and is marked `stale` when a refresh could not refit it.
- If Prophet cannot be installed the pipeline still completes: forecasts are simply `unavailable`, and the site says so.

---

## Agent-ready export

Every daily run publishes `data/bot_context.json` (served at `/data/bot_context.json`), the only source of the [Telegram agent](telegram.md#telegram-agent), which should only ever quote auditable QuantLens numbers. It is built in the refresh job after the snapshot is validated and before the gates, which check it, and committed with the snapshot.

```jsonc
{
  "schema": "quantlens.bot_context/1", "asOf": "2026-11-22T02:32:27Z", "builtAt": "…", "source": "…",
  "notes": ["Every number is computed by the QuantLens engines…", "A value is {\"v\": …} or {\"na\": \"<reason>\"}…"],
  "units":   { "rs1m": "fraction: (1 + asset return) / (1 + benchmark return) - 1 over 30 days, against 'vs'", … },
  "regime":  { "state": "stressed", "levels": {…}, "ratio": 1.16, "invertedStreak": 4, "rules": {…} },   // no history
  "events":  [ { "date": "2026-12-09", "kind": "fomc-decision", "label": "FOMC rate decision (+ projections)", "at": "…" }, … ],
  "triggers":[ { "kind": "move", "ticker": "AMD", "dailyReturn": -0.132, "zScore": -2.09, "rule": "size", "threshold": 0.1 }, … ],
  "rotation":{ "benchmark": "the S&P 500 in USD …", "groups": [ { "group": "Defensives", "quadrant": "Leading", "rs1m": 0.205, "rs3m": 0.282, "members": [ "WMT", "LLY" ] }, … ] },
  "stress":  { "state": "Cautious", "multiplier": 1.15, "flags": 1, "active": 1, "status": "vix-only", "pillars": {…}, "rules": {…} },   // V5.0
  "radarRecord": { "from": "2022-07-08", "to": "2026-10-15", "assets": 26, "horizon": 63, "all": 0.0830422,               // V5.2
                   "tiers": { "Healthy": { "days": 9413, "mean": 0.0716656, "excess": -0.0164707, "upShare": 0.62573 }, … },
                   "meanIc": -0.168, "positiveIc": 6, "icAssets": 26, "reliable": 0, "multiplier": 1,
                   "stops": { "medium": { "hold": 126, "entries": 25094, "stopMean": 0.165102, "hitShare": 0.251415, "recoveredShare": 0.736725, … }, … } },
  "assets":  [ { "ticker": "D05.SI", "trend": { "v": "Pullback" }, "rs1m": { "v": -0.0208, "vs": "^STI" }, "beta": { "v": 1.099 },
                 "ewmaVol": { "v": 0.184 }, "shock": { "ret": -0.0183, "z": -1.68, "date": "2026-11-20" }, "spread": { "v": 0.000151 },
                 "amihud": { "v": 0.238 }, "fundamental": { "v": 65.2 }, "nextEarnings": { "date": "2027-02-15", "tradingDays": 58 },
                 "radar": { "tier": "Neutral", "score": 2, "scores": [2, 2, 2], "held": false, "vs": "^STI", "dividendTrap": true,
                            "dividendYield": 0.049, "drawdown": -0.1497, "yearReturn": 0.2909, "tick": 0.01,
                            "stops": { "medium": { "init": -0.122, "breakeven": 0.1526, "trail": -0.1403,
                                                   "initPrice": 58.04, "breakevenPrice": 76.2, "trailPrice": 56.83 }, … },
                            "warnings": [] }, … },
               { "ticker": "BTC-USD", "beta": { "na": "BTC-USD is the benchmark for crypto: measured against itself its beta is 1 by definition." }, … } ]
}
```

- **The engines, not a copy of them.** `scripts/bot_context.mjs` runs the site's own engines over the snapshot (trend regime, scores, relative strength against each asset's benchmark, its rotation quadrant against the S&P 500 in USD, beta, EWMA volatility and one-day VaR over the last year, the latest move in σ, the tick-floor spread, Amihud, traded value, the next earnings and ex-dividend dates). The triggers come from `collect_triggers`, the same function the Telegram message is rendered from, against the same previous snapshot, so the export and the message cannot disagree.
- **Every gap has its reason.** A value is `{"v": …}` or `{"na": "<the engine's own reason>"}`; nothing is filled in.
- **Small enough to read whole.** About 50 KB for 30 assets since V5.2 (49 KB with V5.0, 29 KB before), against a 64 KB limit the validator enforces, with no candle or history arrays (no list may hold more than 64 items) and floats rounded to six significant figures, the radar's fractions to four. Tick-rounded stop prices keep every digit: Bitcoin's stop at 51,716.14 must not become 51,716.1.
- **The Decision Radar (V5.0).** `stress` is the macro regime as the engine counted it; each tradable asset's `radar` holds its tier, score and points, its benchmark (`vs`, or `"self"` for VOO and Bitcoin), the trap check with its yield, drawdown and one-year return, three horizons of stops as fractions of the last close and as tick prices, and its warnings. Indices carry `{"na": reason}`. The schema name is unchanged, so a bot that does not know the new fields keeps working.
- **The radar's track record (V5.2).** `radarRecord` holds the pooled replay of [what followed each tier](methodology.md#what-followed-each-tier-v52) and how often each horizon's stop was hit, about 0.8 KB. The digest and `/radar` quote it, and the agent's rule 10 sends a question about what a tier means for the future to it. A file built without it says `{"na": …}`, and the validator still accepts a V5.1 file.
- **Checked twice.** Gate 1 builds it from the committed snapshot through Node and validates its contract; Gate 2 recomputes the trend regime, relative strength, beta, EWMA volatility, spread, Amihud, rotation quadrant, macro regime and Decision Radar of every asset in the browser and requires the committed file to match.
- **It never blocks the data.** The build step is allowed to fail; the snapshot is still committed, and the previous export stays, with its own `asOf` showing it is a day old.

---

## Changing the watchlist

V6.0: **`scripts/add_ticker.py` adds or removes a ticker in every file that names it**, and checks it first. A watchlist ticker is named in three hand-kept files that have to agree: `scripts/watchlist.json` (the asset), `scripts/news_watch.json` (the words that name it in a headline) and `src/engines/rotationEngine.js` (its rotation group).

```bash
python scripts/add_ticker.py --list-groups
```

```bash
python scripts/add_ticker.py NVDA --group tech
```

The second command looks NVDA up on Yahoo, builds the asset exactly as the daily run would (a ticker the run cannot fetch would be missing from every snapshot), and prints the three changes as a diff. Nothing is written until you add `--write`, and only once every file passes its own validation. Then run both test gates, commit, and the next refresh picks it up.

```bash
python scripts/add_ticker.py NVDA --group tech --aliases "Nvidia, NVDA, Jensen Huang" --write
```

```bash
python scripts/add_ticker.py SOL-USD --write
```

```bash
python scripts/add_ticker.py 9CI.SI --new-group "SG property" --write
```

```bash
python scripts/add_ticker.py WPM --remove --write
```

- It keeps each file's layout (the watchlist's lined-up columns and blocks). A name that was a *related* name in the news watch, such as NVDA, takes its headline words with it.
- Coins get their Binance pair (checked live) and the Crypto group. Indices get no group. Equities and ETFs need `--group` or `--new-group`.
- It refuses markets other than the US, SGX (`.SI`) and London (`.L`), prices in pence, and currencies other than USD and SGD, with the reason.
- `--remove` cleans all three files, including the related names' lists. The benchmarks the engines name (`^GSPC`, `^STI`, `BTC-USD`) and the shock gauges (`^IXIC`) cannot be removed.
- `--offline` skips Yahoo: give `--name` (and `--class` and `--currency` when the ticker does not say them).
- If you hold the asset, add it to `QUANTLENS_HOLDINGS` too (see [Private holdings alerts](telegram.md#private-holdings-alerts-v60)).

What each watchlist entry holds, if you edit by hand:

```json
{ "ticker": "V", "name": "Visa Inc.", "assetClass": "equity", "market": "US",
  "currency": "USD", "lotSize": 1, "binanceSymbol": null, "scoringProfile": null }
```

- `assetClass` is `equity` (stocks and REITs), `etf`, `index` or `crypto`. `market` is `US`, `SG`, `UK` or `CRYPTO`; it decides when a day's candle counts as complete, which session an earnings time is judged against, and whether two assets are compared daily or weekly.
- For equities, `scoringProfile: null` lets the script choose from the sector (`CORPORATE`, `FINANCIAL` or `REIT`); set one of those to override. ETFs, indices and crypto always use `ETF`, `INDEX` and `CRYPTO`.
- Crypto assets also need a `binanceSymbol` for the live feed and the backup prices (for example `AVAXUSDT`).
- Index symbols keep Yahoo's leading caret (`^GSPC`). London listings end in `.L`; use one quoted in USD or SGD (`CSPX.L` is in USD), because other currencies cannot be converted. A US-listed ADR such as `BHP` is a US asset for every purpose here, though its reporting calendar is its home market's.
- Assets need at least 200 completed daily candles. History shorter than five years is fine; the backtest and the `5Y` range simply use what there is.
- Keep the list to about 30 tickers. Each one costs a pause, a handful of requests, an event calendar for stocks and two model fits; 30 runs in about 100 seconds, well inside the time budget.
