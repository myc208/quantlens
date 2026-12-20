# Testing and CI

[README](../README.md) · [Architecture](architecture.md) · [Data pipeline](data-pipeline.md) · [Methodology](methodology.md) · [Telegram](telegram.md) · [Testing and CI](testing.md) · [Design notes](design-notes.md) · [Maintenance](../MAINTENANCE.md)

The workflows, the two test gates, deployment, and (V6.0) Dependabot, the Worker deploy and the daily health check.

---

## Every workflow at a glance (V6.0)

| Workflow | When (UTC) | What it does | Secrets it may use |
|---|---|---|---|
| `update-market-data.yml` | daily 22:30, every push and pull request | refresh → validate → Gate 1 → Gate 2 → commit → deploy Pages → briefing and holdings alerts | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `FRED_API_KEY` (FRED steps only), `QUANTLENS_HOLDINGS`, `QUANTLENS_HOLDINGS_CHAT_ID` |
| `news-watch.yml` | hourly 00:17-21:17 on weekdays, every six hours at weekends | the major-news and market-shock watch | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `GEMINI_API_KEY` (all optional) |
| `health.yml` | daily 03:15 | the health check: opens, updates or closes one "QuantLens health" issue | the workflow's own token |
| `worker.yml` | changes to `worker/`, the engines or the export | the Telegram agent's tests | none |
| `worker-deploy.yml` | the Worker's code reaching `main` | tests, then `wrangler deploy` | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` (optional) |
| `gemini-check.yml` | Mondays 07:23 | ten fixed questions to the agent's model | `GEMINI_API_KEY` |
| `sync-macro-calendar.yml` | the 1st of each month, 06:00 | refreshes the macro calendar and proposes it as a pull request | `FRED_API_KEY` |
| Dependabot (`.github/dependabot.yml`) | weekly (actions), monthly (pip) | pull requests for outdated actions and pinned packages; nothing merges by itself | none |

What to do when one of them fails, and the routine upkeep, is in [MAINTENANCE.md](../MAINTENANCE.md).

### The daily health check (V6.0)

`scripts/health_check.py` checks, once a day: the snapshot was written in the last 30 hours and no more than a quarter of the watchlist is carried over; the latest run of each scheduled workflow succeeded and is recent enough for its schedule (GitHub switches a schedule off after 60 days without a commit, silently); `news.json` on the `live` branch is at most 8 hours old; `data/alerts.json` is a valid alert log; and the macro calendar covers at least the next 60 days. With a problem it opens one issue titled *QuantLens health: N problems*, rewrites its body on later runs and comments only when the list of problems changes; once every check passes it closes the issue with a comment. GitHub notifies you of the issue, so a silent failure does not go unnoticed. `python scripts/health_check.py --dry-run` prints the report locally.

### Dependabot and the Worker deploy (V6.0)

- **Dependabot** opens one grouped pull request a week for the workflows' actions, and one a month for the pinned Python packages (`vaderSentiment`, `prophet`, `exchange_calendars`), which define what stored numbers mean. `yfinance` is left out on purpose: it has only a lower bound, because Yahoo's fixes ship in new releases. Each pull request runs both gates; you merge it.
- **`worker-deploy.yml`** deploys the Telegram agent when its code (or the engines it imports) reaches `main`, after its tests pass with no secret at all. It needs the repository secret `CLOUDFLARE_API_TOKEN` (a Cloudflare API token from the *Edit Cloudflare Workers* template; add `CLOUDFLARE_ACCOUNT_ID` if the token can see more than one account). Without it the job leaves a notice and deploys nothing, and `npx wrangler deploy` by hand still works. A deploy uploads the code and the `[vars]` of `wrangler.toml` only: the Worker's own secrets stay in Cloudflare.

## CI/CD and the testing gates

The daily workflow, `.github/workflows/update-market-data.yml`, has three jobs; a second, monthly workflow keeps the macro calendar current (see [the monthly sync](methodology.md#the-monthly-calendar-sync)), a third, `worker.yml`, runs the Telegram agent's tests whenever `worker/` or `data/bot_context.json` changes, and a fourth, `gemini-check.yml` (V5.2), asks the agent's model ten fixed questions every Monday (see [Telegram agent](telegram.md#telegram-agent)).

```mermaid
flowchart LR
  subgraph T["Triggers"]
    S["schedule 22:30 UTC"]
    D["manual dispatch"]
    P["push to main"]
    PR["pull request"]
  end
  S --> REF["refresh"]
  D --> REF
  P --> TEST["test"]
  PR --> TEST
  REF --> FRED["FRED stress pillars, never blocks"] --> V["validate snapshot"] --> BCX["agent context, never blocks"] --> G1["Gate 1: 309 pipeline unit tests"] --> G2["Gate 2: 448 browser tests in headless Chrome"] --> C["commit snapshot and context"]
  C --> TG["Telegram briefing, always runs, never fails the job"]
  V -.->|"any failure"| TG
  TEST --> V2["validate, Gate 1, Gate 2"]
  C --> DEP["deploy to Pages"]
  V2 -->|"never on a pull request"| DEP
```

| Job | Runs on | What it does |
|---|---|---|
| `refresh` | schedule, manual dispatch | Fetch → add the FRED stress pillars (V5.0; never fails, falls back to the VIX pillar) → validate the schema → build `data/bot_context.json` (allowed to fail) → **Gate 1** → **Gate 2 against the new data** → commit → Telegram briefing. If any check fails, nothing is committed; the briefing still runs and reports the failure. |
| `test` | every push and pull request | Validate the committed snapshot → Gate 1 → Gate 2. |
| `deploy` | after a successful `refresh` or `test`, never on a pull request | Publish the static site to GitHub Pages. |

**Gate 1: pipeline unit tests** (`python -m unittest discover -s scripts -p "test_*.py"`). 309 tests of the Python side (V6.0 adds the news watch's rules at their boundaries, the holdings alerts, the price guard and backup prices against fake providers, the health check against a fake GitHub, `add_ticker.py` on copies of the real files, and the site's install files), 30 of them for V5.0 (FRED parsing and every pillar rule at its boundary, the stale carry-over and the VIX-only fallback with no request made, the key kept out of every message, the ES3.SI benchmark, the radar's export contract and the Python and JavaScript states agreeing): number sanitisation, the trailing-twelve-month guards, de-duplication boundaries, RSS parsing, the MAS table parser, the risk-free fallback chain, deadlines and retries, forecast helpers including a real Prophet fit on a synthetic trend, the five-year history split and its join check, dividends, earnings timing against each exchange's hours, the events block, the market regime (its rules at their boundaries, today's intraday value dropped, the fallback to a recent reading, validation that rejects a reading that does not add up), the macro calendar (offsets against New York's daylight-saving rules, meeting days, derived minutes, coverage), US and SGX half-day cutoffs (a 1:15 p.m. New York candle dropped and a 1:25 p.m. one kept; 12:15 against 12:25 in Singapore), the monthly calendar sync against offline fixtures of every source (a full sync must reproduce the committed file, a failed source keeps its entries, the FRED key never reaches a message), the agent-ready export's contract, snapshot validation, the asset-class and market rules (including the London close), the Price-to-Book check, and the whole Telegram briefing against a fake API: several recipients, every trigger at its boundary (2.50σ against 2.51σ, a 10% day against 9.99%, 5 trading days against 6, exactly 48 hours, a trend flip after one close against two), triggers not repeated at weekends, the week-ahead edition, a quiet day with no ⚡ block and no filler, the trend tally and the heading-up and heading-down lines in plain words, with no BUY, HOLD or SELL left in any edition, a failed step moved to the top, and (V5.2) Dead Money crossings (into, out of, a one-session blip that is neither, Healthy ↔ Neutral never) and macro-regime changes at their boundaries, with the tone line saying which way the tone moved.

**Gate 2: the browser suite, headless** (`python scripts/run_browser_tests.py --min-tests 100`). The runner starts a local web server, launches headless Chrome or Edge at `tests/engines.test.html`, and waits for the page to report its results to a one-time same-origin URL. It uses only the Python standard library.

| Exit code | Meaning |
|---|---|
| `0` | Every test passed, and at least `--min-tests` ran |
| `1` | A test failed. The failing test names and messages are printed |
| `2` | The suite could not run (no browser, page missing, timeout, a module failed to import) |

`--min-tests` guards against the quietest failure of all: a broken import that makes the page run *zero* tests and report zero failures.

Why the gate matters here in particular: **the data changes every day and the code does not.** A daily refresh is a daily deployment of new inputs. Gate 2 runs the engines over the *new* snapshot before it is committed (including the five-year backtest of every asset, the crash replays and the rotation), so a provider-side change that would produce a broken page is stopped at the gate and yesterday's site stays up.

Other properties:

- **Why the workflow deploys Pages itself.** A commit pushed with the built-in `GITHUB_TOKEN` does not start other workflows. Deploying in the same run guarantees a data commit is always published.
- **Least privilege.** The default token permission is read-only; `contents: write` is granted to the refresh job alone and `pages: write` to the deploy job alone.
- **Node.js 22** is set up in both the refresh and test jobs. It runs `scripts/signals.mjs` for the briefing, and Gate 1 tests that bridge over the committed snapshot.
- **Dependencies.** `prophet` and `vaderSentiment` are pinned because they define what stored numbers mean. `yfinance` has a lower bound only: when Yahoo changes an endpoint the fix ships in a new release, and the gates catch any drift in what it returns.
- **Self-sustaining.** GitHub disables scheduled workflows in repositories with no activity for 60 days; the daily data commit counts as activity. Scheduled runs are best-effort on GitHub's side, and manual dispatch covers a skipped day.

---

## Testing

Two suites run in CI as deployment gates, and a third covers the Telegram agent.

**`tests/engines.test.html`: 448 tests in 69 suites**, a zero-dependency test page. Open it in a browser and it runs in about fifteen seconds, reporting through the page, the tab title and a small report object that the headless runner collects.

**`scripts/test_*.py`: 309 tests** of the Python side in nine files, standard-library `unittest`, with no network: every provider (Yahoo, Binance, FRED, GitHub, Telegram, Gemini, the calendar sources) is faked.

**`worker/test/*.test.mjs`: 173 tests** of the Telegram agent, `node --test` with no dependencies and no network, the weekly Gemini check's own included, against a fake Gemini (see [Telegram agent](telegram.md#telegram-agent)). The `Worker tests` workflow runs them on every change to `worker/`, the engines or the export, and `worker-deploy.yml` runs them again before every deploy.

Every formula is verified against an independent source of truth:

| Method | Examples |
|---|---|
| **Hand-computed values** | SMA, EMA and ATR on four-to-five-point series; a full corporate score of 76.238 from six sub-scores; closes of 100, 120, 90, 108 giving a +8% return, a −25% drawdown and a 60% range position; EWMA variance step by step; VaR and CVaR on a sorted list; Spearman correlation on tied ranks; a 60/40 crash replay of −2% with a −12.5% drawdown and contributions that add up; the five trend regimes at their boundaries (RSI exactly 70, equal EMAs, close exactly on the 200-day average) |
| **Published worked example** | The 14-period RSI example used in most tutorials: 70.53, 66.32, 66.55, 69.41 |
| **Independent implementation** | Ledoit-Wolf shrinkage against a NumPy port of the authors' own code; beta, R² and the standard error against NumPy least squares; the eigen-decomposition and the concentration figures against NumPy `eigh`; Corwin–Schultz against a separate Python implementation |
| **Closed-form results** | A constant-correlation matrix's eigenvalues (`1 + (n − 1)ρ`, then `1 − ρ`) and a crowded portfolio with exactly one effective bet; Monte Carlo percentiles against the lognormal formula; a driftless price reaching a 2R target before its stop one time in three; portfolio volatility against a hand-computed `wᵀΣw` with its covariance term |
| **Algebraic identities** | The correlation haircut restores combined variance to `n`; risk shares total exactly 1; a currency move enters the return as `(1 + r)(1 + fx) − 1` (checked again for the S&P 500 in SGD in every crash window, and for a flat SGD price measured in USD in the rotation); the bootstrap's drift correction makes the average of `exp(move)` exactly 1 |
| **Invariants over a grid** | Across 108 combinations of account, risk, ATR and lot size, the amount at risk never exceeds the budget, the cap is never breached and units are whole lots; across account sizes and volumes, the 5% volume cap is never exceeded |
| **Invariants on any day's data** | Tests that read the live snapshot check only what must always hold: beta contributions add up to the portfolio's beta, variance shares sum to 1, R² stays between 0 and 1, the spread equals one tick ÷ price where the grid is known, and the browser's regime agrees with the pipeline's. They never assert which stocks are crowded today |
| **Independent recomputation** | SMA, EMA and MACD recomputed from raw candles for every real asset; headline tone recomputed from the stored story scores; the backtest's last day reproduces the live Technical score and the live trend regime for every asset, and the radar replay's last day the live tier; the portfolio's stop sum equals each holding's live medium stop at its weight; the rotation's own-market relative strengths equal the factor engine's; each crash window starts at the S&P 500's highest close inside it |
| **Contract checks on real data** | Every metric of every asset in the committed snapshot, for every time range including `5Y`, passes `validateTrace`, contains no `NaN` or `Infinity`, and has a Guided-mode explainer |
| **Exact boundaries** | De-duplication at a similarity of 0.85 and at 24 hours; 15 against 14 overlapping returns; earnings exactly at the 21st trading day against the 22nd; the 10-day join gap; midnight New York as "unknown"; VIX ÷ VIX3M exactly 1.00 and 0.95, and VIX exactly 20; SGX ticks at S$0.20 and S$1.00 |
| **Concurrency** | The job runner with a fake worker whose replies arrive out of order: the stale reply is dropped, queued requests coalesce, a timeout surfaces as an error, and the main-thread fallback gives identical results |
| **Failure injection** | Corrupted candles, `NaN` strings, a wrong schema version, malformed history, dividends, events, news and forecast blocks, HTTP errors, invalid JSON, timeouts, a dead WebSocket, a missing MAS table, a Telegram chat that rejects the message while others accept it |
| **Secrets** | The bot token and every chat id are absent from every log line, in every failure path, with one recipient or several |
| **The real site at three widths** (V6.0) | Every view at 375, 768 and 1280 px: rendered, nothing wider than the screen, no script error; a derivation opened and closed on a phone; the leaderboard with text 5% and 50% wider than the machine's fonts (letter-spacing, so the result does not depend on the fonts installed), and after a resize |
| **Pure view helpers** | Command-palette ranking (title over keyword, every word must match), leaderboard ordering (missing values last in both directions, ties broken by 3-month relative strength; in the radar set Healthy first and then by score, traps first, the tightest stop first), and rounding a suggested mix to whole percentages that total 100 |

The suite also asserts architectural promises: the default view has an empty query string, account size is never serialised, an old `verdict=` link is ignored safely, no trace of any asset mentions BUY, HOLD or SELL, and the page writes nothing to browser storage.

---

## Deployment

1. Push the repository to GitHub.
2. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
3. Run the workflow once from the Actions tab (or push to `main`). From then on it refreshes the data, runs both gates and redeploys every day.

No secrets, tokens or environment variables are needed for the site. Every optional secret, what it turns on and the steps after a merge are listed in [MAINTENANCE.md](../MAINTENANCE.md#setup). Optional: the two Telegram secrets (see [Daily Telegram briefing](telegram.md#daily-telegram-briefing)), `FRED_API_KEY` plus the *Allow GitHub Actions to create and approve pull requests* setting for [the monthly calendar sync](methodology.md#the-monthly-calendar-sync) (since V5.0 the daily run also reads the credit and rates pillars of the [macro regime](methodology.md#decision-radar) with it; without it the regime uses the VIX pillar alone), and the [Telegram agent](../worker/README.md), a separate Cloudflare Worker with its own four secrets.
