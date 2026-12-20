# Methodology

[README](../README.md) · [Architecture](architecture.md) · [Data pipeline](data-pipeline.md) · [Methodology](methodology.md) · [Telegram](telegram.md) · [Testing and CI](testing.md) · [Design notes](design-notes.md) · [Maintenance](../MAINTENANCE.md)

What every figure means and how it is computed: the risk model, event risk, the regimes, the Decision Radar, market sensitivity, liquidity, trend regimes, crash replays, rotation, (V6.0) the five-year record and portfolio income, and the mathematics.

---

## The risk model

V2's risk figures assumed returns were normally distributed with a constant volatility. Neither is true: markets have fat tails and calm and stormy spells. V3 replaces each assumption with something measured from the asset's own returns, and keeps every piece traceable. All of it lives in `src/engines/riskEngine.js`, except the simulation, which stays in `monteCarloEngine.js`.

### EWMA volatility

`σ²ₜ = λ·σ²ₜ₋₁ + (1 − λ)·r²ₜ₋₁`, with `λ = 0.94` (the RiskMetrics value), seeded with the mean of the first 20 squared daily returns and annualised by √252 (√365 for crypto). It needs 30 returns. Today's squared return carries 6% of the weight and the weights halve about every 11 days, so the figure reacts to a storm within days, where an equal-weighted standard deviation over a year barely moves.

The matrix shows it next to the equal-weighted volatility of the same window, and the trace calls it rising when it is more than 15% above that figure and falling when more than 15% below. On 21 November 2026, a day after a sharp sell-off in chip stocks:

| Asset | EWMA volatility | Equal-weighted, same year | Reading |
|---|---|---|---|
| `AMD` | 118.5% | 75.1% | Rising sharply: it fell 13% on 20 November |
| `MU` | 105.1% | 84.5% | Rising |
| `VOO` | 24.4% | 14.2% | Rising: even the broad market is in a stormier spell than its year suggests |
| `D05.SI` | 18.4% | 15.7% | Slightly elevated |

### Historical VaR and CVaR

No distribution is assumed: the window's actual daily returns are sorted, and the tail is read straight off them.

- **VaR** at level `c` is the loss at the `(1 − c)` percentile, interpolated linearly between neighbouring observations.
- **CVaR** (expected shortfall) is the average of every return at or below that percentile: how bad the bad days were, not just where they start.
- **Levels and horizons:** 95% and 99% for one day, and 95% for ten days from overlapping 10-day returns (the trace notes that overlapping windows are not independent).
- **Minimum data:** 100 returns for a 95% figure (the tail is then 5 days) and 250 for a 99% figure (2 to 3 days). Below that the metric is `N/A` and says which range to choose. A tail resting on fewer than five observations is flagged as fragile.

| `VOO`, 1-day | 1 year | 5 years |
|---|---|---|
| VaR 95% | 1.49% | 1.67% |
| CVaR 95% | 2.13% | 2.52% |
| VaR 99% | 2.32% | 3.11% |
| CVaR 99% | 3.46% | 3.93% |

The five-year figures are larger because the window contains 2022. That is the point of offering `5Y`: a calm year understates what a storm costs.

**At the position level**, the sizing section adds `Position VaR 95%` and (in Pro mode) `Position CVaR 95%`: the position value times the one-day tail loss, in the account currency, so the planned 1R loss can be compared with what one bad day has actually cost.

### Monte Carlo: a filtered block bootstrap

The simulation no longer draws from a bell curve. By default it **resamples the asset's own days**, rescaled to today's volatility:

1. **Filter.** Each daily log return is divided by the EWMA volatility known the day before: `zₜ = rₜ ÷ σₜ`. The residuals keep the shape of the asset's moves (fat tails, skew) without the volatility regime they happened in.
2. **Standardise and rescale.** The residuals are set to mean 0 and variance 1, then multiplied by **today's** EWMA volatility.
3. **Resample in blocks.** Paths are built from blocks of 10 consecutive days, drawn with a circular bootstrap, so volatility clustering and short-run dependence survive inside each block.
4. **No trend.** Every step is shifted by `c = ln(mean(exp(moves)))`, so the expected price at every horizon equals today's. The trace shows the correction. (Pro mode can still switch to the historical mean return.)
5. **Fallback.** With fewer than 60 residuals (the `1M` range, and `3M` for stocks) there is too little to resample, so that run uses the normal model and says why.

The difference is not cosmetic. Over 21 trading days from the 21 November close:

| Asset | Bootstrap, 5th to 95th percentile | Normal model, same window |
|---|---|---|
| `AMD` | 0.56× to 1.68× today's price | 0.69× to 1.38× |
| `BTC-USD` | 0.77× to 1.32× | 0.83× to 1.18× |

Two things widen the bootstrap fan: today's volatility is far above the year's average, and the real days have fatter tails than a normal distribution. The paths still contain **no earnings jump**; when a release falls inside the simulated horizon, the sandbox says so above the chart (see [Event risk](#event-risk)).

The normal model stays in the engine as the fallback, and is still tested against the exact lognormal percentiles `S·exp(d·T ± 1.645·σ·√T)`.

### Ledoit-Wolf shrinkage

A sample covariance matrix estimated from a year of returns is noisy, and portfolio maths amplifies the noise: the "best" mix leans on whichever correlation happened to come out lowest. Ledoit and Wolf's estimator (2004, constant-correlation target) blends the sample matrix `S` with a structured target `F` that keeps every variance but sets every correlation to their average:

`Σ = δ·F + (1 − δ)·S`, with `δ = max(0, min(1, κ ÷ T))`, where `κ` measures how much of `S`'s distance from `F` is estimation error, and `T` is the number of returns.

- **Two assets are never shrunk:** with one correlation, the target equals the sample.
- **Three assets often shrink fully.** For `AMD`, `MU` and `VOO` over a year, the sample correlations are 0.658, 0.660 and 0.564. The estimator judges the gap between them to be within estimation noise and sets `δ = 1`: all three become 0.627.
- **More assets, less shrinkage.** Eight US stocks over the same year gave `δ = 0.04`: with 28 pairwise correlations, the sample carries real information about which pairs differ.

The portfolio trace shows `δ`, the average correlation and the unshrunk statistics. The implementation is tested against an independent NumPy port of the authors' published code.

### Weekly returns across time zones

US, London and Singapore close hours apart, and crypto never closes. A daily correlation between two such assets pairs moves that happened at different times, and understates how closely they really move. V2 flagged this; V3 fixes it:

- **Correlation.** A pair that trades in different sessions is measured on **weekly** log returns, Friday close to Friday close (a weekend day maps to the following Friday), once at least 15 weekly returns overlap (about four months). On `1M` and `3M` there are too few weeks, so the daily figure is shown and labelled as a lower bound.
- **Portfolio.** A mix of sessions uses weekly returns throughout, annualised by 52.

| Pair | V2: daily closes | V3 |
|---|---|---|
| `VOO` / `CSPX.L` (the same index, New York and London) | 0.71 | **0.954** weekly |
| `VOO` / `^GSPC` (same session) | 0.998 | 0.998 daily, unchanged |

---

## Event risk

A stop-loss assumes the price passes through it. An earnings release can gap the price straight past it, and the ATR stop, the simulation and the projection all ignore scheduled events. V3 puts them on the screen. The engine is `src/engines/eventEngine.js`; the data comes from the pipeline's event calendar.

| Metric | What it shows | How |
|---|---|---|
| **Next earnings** | The date (and a second date when Yahoo's calendar and its list of earnings dates disagree), the release time if known, calendar days and trading days away | Flags whether it falls inside the sizing horizon (21 trading days), each simulation horizon (21, 63, 126) and the 30-day projection |
| **Earnings-day move** | The typical move and the worst fall | The median absolute reaction over the stock's past releases, measured from its own closes. Needs at least 4 releases |
| **Next ex-dividend** | The date, whether it is Yahoo's or estimated, and the expected price drop | Drop ≈ last dividend ÷ last close |
| **Loss in an earnings gap** (gap risk, in the sizing section) | What the suggested position would lose if the price gapped down by the worst earnings-day fall on record, against the planned amount at risk | `position value × |worst fall|` |

**Measuring the reaction.** The reaction day depends on when the company reported:

| Release timing | Reaction measured as |
|---|---|
| `before-open`, `during-session` | close of the release day ÷ close of the session before |
| `after-close` | close of the next session ÷ close of the release day |
| `unknown` | close of the session after ÷ close of the session before: two sessions, so the move is captured either way |

**Estimating the ex-dividend date.** Yahoo lists a future ex-date for few stocks (5 of the 18 payers on 21 November 2026). Otherwise the date is estimated as the last ex-date plus the median gap between the last nine payments (gaps outside 20 to 400 days are ignored), rolled forward at most twice, and labelled as an estimate. Trading days are counted as weekdays less the market's holidays from the macro calendar (NYSE for US listings, SGX for Singapore); London's holidays are not listed, so a count for `CSPX.L` can run a day long.

What the 21 November 2026 snapshot shows:

- **Coverage.** 17 of the 21 stocks have at least four dated releases. `BHP`, `AJBU.SI`, `A17U.SI` and `J69U.SI` have too few in Yahoo's list, and say so. ETFs, indices and crypto have no earnings: their event metrics are `N/A` with that reason, except an ETF's estimated ex-dividend date.
- **Size.** Typical earnings-day moves range from 1.2% (`U11.SI`) to 9.8% (`ORCL`). The worst falls on record include −17.3% for `AMD` and −16.2% for `MU`.
- **What it means for sizing.** The gap matters most where the stop is tight compared with the stock's earnings history. With the default stop of 2 × ATR, `WMT`'s worst earnings-day fall (−11.4%) is 2.5 times its stop distance, `C6L.SI`'s (−9.5%) 2.4 times and `LLY`'s (−14.1%) 2.2 times: a repeat would cost more than twice the planned 1R loss, because a gap does not stop at the stop. At the other end, `MU`'s worst fall (−16.2%) is 0.8 times its stop distance: after its recent swings, its ATR stop is already wider than its worst earnings gap. The gap-risk row puts the number next to the planned loss either way.
- **Inside the sizing horizon.** `MU` (around 17 December, after the close) and `ORCL` (around 14 December) report within the next 21 trading days, so their sizing rows, simulation and projection all carry the warning.

### The macro calendar: FOMC, CPI and market holidays

Company events are not the only scheduled gaps. `scripts/macro_calendar.json` holds the Federal Reserve's rate decisions and minutes, the US CPI releases, and the weekday closures of the NYSE and SGX, from the Fed, BLS (through FRED), NYSE and Ministry of Manpower sources it links to. Since V3.4 a monthly workflow refreshes it and proposes the result as a pull request (see [the monthly sync](#the-monthly-calendar-sync)); the daily run only reads it, copying it into an optional `macro.calendar` block of the snapshot (the last 30 days and everything ahead).

```jsonc
{ "type": "fomc-decision", "date": "2026-12-09", "at": "2026-12-09T14:00:00-05:00", "meeting": "2026-12-08/09", "projections": true }
{ "type": "cpi",           "date": "2026-12-10", "at": "2026-12-10T08:30:00-05:00", "period": "2026-11" }
{ "type": "fomc-meeting",  "date": "2027-10-27", "meeting": "2027-10-26/27", "decision": false }
{ "type": "market-holiday", "date": "2026-11-26", "market": "US", "name": "Thanksgiving Day" }
```

- **Times carry their UTC offset**, so nothing downstream does daylight-saving arithmetic. Gate 1 checks every offset against New York's rules, every CPI at 8:30 a.m., every decision on the second day of its meeting, and every derived minutes date at three weeks after its decision.
- **What is in it and what is not.** Projections are marked only where the Fed's calendar shows them (December 2026); the 2027 meetings are not marked until it does. The Fed's revised 2027 schedule has no December meeting, and its October meeting is a strategy meeting with no policy decision, so it is listed but never treated as market-moving. 2027 minutes dates follow the Fed's stated rule and are flagged `derived` until the calendar lists them.
- **It never fails a run.** An unreadable or invalid file gives an unavailable block and a warning. Coverage is checked against the file's own `updated` date, not today's, so the tests do not start failing as time passes; when the calendar is within 60 days of running out, the step summary and the explanation view say so.
- **On the site:** a **Next macro** pill in the top bar (amber within 48 hours) opens the next FOMC decision or CPI release with its time in New York and Singapore, the US trading days until then and what else is due in the next 7 days. The Events section repeats it for each compared asset and says when it falls inside the 21-day sizing horizon, and the risk sandbox notes when the first simulated horizon contains it.
- **Holidays make trading-day counts exact.** Thanksgiving week has four US sessions, not five, which matters for "earnings within 5 trading days".
- **Half days end the session early.** The `market-early-close` entries move the US close to 13:00 New York (the day after Thanksgiving, Christmas Eve) and, since V3.4, the SGX close to 12:00 noon Singapore (the eves of Chinese New Year, Christmas and New Year when they fall on a trading day: 24 and 31 December 2026, 5 February 2027, 24 and 31 December 2027). Each market gets only its own half days, so a half-day candle is kept from 13:20 New York or 12:20 Singapore rather than thrown away until the next run, and validation checks each market's half-day time.
- Context only, like the regime: it changes no score, trend regime or position size.

### The monthly calendar sync

`scripts/sync_macro_calendar.py`, run on the 1st of each month by `.github/workflows/sync-macro-calendar.yml`:

| Part | Source | If the source fails |
|---|---|---|
| FOMC decisions, strategy meetings, minutes | The Fed's FOMC calendar page: a `*` marks projections, "Strategy Meeting" means no decision, "Released …" gives past minutes; later minutes are a date already confirmed in the file, or decision + 21 days marked `derived`; the page's note on next year's first meeting is read too | the existing entries stay |
| CPI releases | FRED's release dates for release 10, at 8:30 a.m. New York, each covering the month before (a recorded period is kept, for a delayed release). Needs the `FRED_API_KEY` repository secret; the BLS site refuses scripted requests | the existing entries stay, and the pull request says why |
| US closures and half days | `exchange_calendars` (XNYS), pinned | the existing entries stay |
| SG closures | data.gov.sg, the Ministry of Manpower's gazetted holidays, with a back-off when it rate-limits | the existing entries stay |
| SGX half days | by rule from the SG holidays: the eves above, when they are weekdays and not holidays | with the SG holidays |

- **The window** runs from the first day of last month (so the 30-day look-back is always covered) to 18 months ahead; **coverage ends where the shortest source does** (today: 31 December 2027, because the Fed and MOM have published through 2027), and it keeps its old start when a source failed. **It never shrinks because a source is behind:** a source that lists less than the file (FRED, for example, loads next year's CPI dates only once BLS publishes them) replaces the file's entries up to its own horizon and keeps the file's later ones, and the pull request says so.
- **Nothing unchecked is proposed.** The merged file must pass the pipeline's own calendar validation, or nothing is written and the job fails. Otherwise the workflow runs Gate 1 and Gate 2 and opens (or updates) one pull request from `automation/macro-calendar`, whose description lists every added, removed and changed date by source. A month in which nothing changes from today on opens no pull request.
- **The file stays readable.** The writer reproduces the committed layout byte for byte, one event per line in a fixed order, so a pull request shows one line per change.
- **Verified against the hand-kept file.** A live dry run on 22 November 2026 (the Fed page, data.gov.sg and `exchange_calendars`) reproduced the calendar with zero changes, including every SGX half day and the October 2027 strategy meeting.
- **One-time setup:** add the `FRED_API_KEY` secret (free from FRED), and tick *Settings → Actions → General → Allow GitHub Actions to create and approve pull requests*. A pull request opened with the workflow's token does not start the Test workflow by itself; both gates have already run in the sync job, and closing and reopening the pull request runs them again.

Where it appears: an **Events** section in the comparison, a **gap-risk** row in sizing, a warning on the projection when earnings fall inside its 30 days, a banner above the Monte Carlo fan when a release falls inside the simulated horizon, an `Earnings 23d` chip on the leaderboard, and an earnings section in the Telegram briefing.

---

## The market regime

Every risk figure on the site is measured from past days, so it catches up with a change in the market only after the fact. Option prices do not: the VIX curve shows what protection costs today. V3.1 reads it once a day.

| Index | What it prices |
|---|---|
| `^VIX9D` | Implied volatility of the S&P 500 over the next 9 days |
| `^VIX` | Over the next 30 days |
| `^VIX3M` | Over the next 3 months |

Normally the curve slopes up (contango): more time, more uncertainty. When the 30-day level reaches the 3-month one the curve is inverted, which means traders pay more for protection now than later. That is what stress looks like in option prices.

| State | Rule | Share of sessions, Nov 2021 to Nov 2026 |
|---|---|---|
| **Normal** | VIX below 20 and VIX ÷ VIX3M below 0.95 | 63% |
| **Elevated** | anything in between: VIX at 20 or more, or a flat curve | 31% |
| **Stressed** | VIX ÷ VIX3M at 1.00 or more: the curve is inverted | 6% (71 sessions; 18 in the last year) |

- **One rule, two readers.** The pipeline classifies the regime for the Telegram briefing and stores the thresholds in the block. The browser applies the same rules to the same stored levels for its explanation views, and a test checks that the two agree on the committed snapshot.
- **What it shows.** A pill in the top bar opens the derivation: the state, VIX with the daily move it implies (`VIX ÷ √252`) and where it ranks in the last year and in five years, `VIX ÷ VIX3M` with the run of inverted sessions, and `VIX9D ÷ VIX` for the front of the curve. While the curve is inverted a banner over every view says what that means, and can be hidden until the next visit.
- **Context only.** The regime is not an input to any score, trend regime or position size. V3.3 uses the five years of stored history to split the backtest by regime (see [Trend regimes and their track record](#trend-regimes-and-their-track-record)): no regime turned the score into a forecast, so gating anything on it would be curve-fitting.
- **One pillar of three since V5.0.** The VIX curve is the volatility pillar of the [Decision Radar's](#decision-radar) macro regime, whose multiplier widens the radar's stops (not the position sizer's, and no score). That is sizing room for larger daily swings, not a prediction.
- **On 21 November 2026** the regime was stressed: VIX 35.89 above VIX3M 30.94 (a ratio of 1.16), the 4th inverted session in a row, with VIX at its highest close of the year and VIX9D at 40.72.

---

## Decision Radar

V5.0 asks three things of every holding: how healthy has it been on a total-return basis, is its yield a trap, and where would a volatility-sized stop sit for the horizon it is held? Two engines answer them, `stressEngine.js` and `radarEngine.js`, run in the browser and, with the same code, in the export the Telegram agent quotes. Every figure has its derivation. None is a forecast, and none says to buy or sell: the trend-regime research found that price-based readouts like these did not predict 21- or 63-day returns on this watchlist.

### The macro regime: three pillars

| Pillar | Flagged when | Source |
|---|---|---|
| **Volatility** | VIX ÷ VIX3M at 1.00 or above: the curve is inverted | Yahoo, the [market regime](#the-market-regime) |
| **Credit** | the US high-yield option-adjusted spread (`BAMLH0A0HYM2`) at 4.50% or more, or at least 0.50 points wider than 20 observations before | FRED |
| **Rates** | the 10-year minus 2-year Treasury spread (`T10Y2Y`) below zero, or a bull steepening: at least 0.35 points steeper over 20 observations while the 2-year yield (`DGS2`) fell | FRED |

The flags are counted over the pillars that could be read: 0 is **Calm** (×1.00), 1 **Cautious** (×1.15), 2 or 3 **Stressed** (×1.35). The multiplier widens every radar stop, so that a stressed market's larger daily swings are less likely to reach it. It changes no score and no tier.

- **A step that never fails.** `fetch_fundamentals.py --stress` runs after the snapshot is written and reads the three series with the `FRED_API_KEY` repository secret, the one the monthly calendar sync already uses. Without the key, or when FRED does not answer, a pillar keeps its previous reading for up to five days, and then the regime falls back to the VIX pillar alone (Cautious at most) and says so. The key never reaches a message, a log or the file.
- **Two readers, one count.** The site recounts the state from the stored flags and rules, and Gate 1 checks that the pipeline and the engine agree on the committed snapshot.
- **On screen.** A *Macro* reading in the top bar shows the state, the multiplier and three pills, *Vol*, *Credit* and *Rates*: marked when flagged, struck through when not read. It opens the derivation.

### Health score and tiers

One point each, on dividend-adjusted closes, so the score is about total return:

| Point | Earned when |
|---|---|
| **Trend** | the close is above its 50-day average, and the 50-day is above the 200-day |
| **Strength** | the 3-month total return is ahead of the benchmark: VOO for US and London listings, the SPDR STI ETF `ES3.SI` for Singapore, Bitcoin for other coins. VOO and Bitcoin are their own benchmarks, so they earn it with a positive 3-month total return |
| **Momentum** | a positive 1-month total return, or, for an income asset (a trailing yield of 3.5% or more), annualised EWMA volatility below 22% |
| **Drawdown** | the close is less than 12% below its 52-week high |

- **Tiers.** 3-4 is **Healthy**, 2 **Neutral**, and 0-1 **Dead Money**, but only when the score was 0-1 on each of the last three sessions; until then it is held at Neutral, so one bad day cannot flip the label. Nothing is stored: the three scores are recomputed from the price history every time.
- **The SGX benchmark.** `ES3.SI` is downloaded each day since V5.0 (five years of adjusted closes since V5.2, at most 1,400 rows, one year before, in the snapshot's `benchmarks` block). Until it is in a snapshot, `^STI` stands in and the derivation says it is a price index, which flatters dividend payers slightly.
- **Indices are left out**: they cannot be bought.

### Dividend trap

A trailing yield of 3% or more, with **either** the price more than 2.5 times the yield below its 52-week high **or** a negative one-year total return. The drawdown is today's, not the deepest of the year, so a stock that fell and fully recovered is not flagged. A falling price pushes the yield up; the check flags a yield that may be high for that reason. It is a screen, not a verdict on the payout.

### Two-stage stops

σ is the daily EWMA volatility over the last year (λ 0.94) and M the regime's multiplier.

| Horizon | Holding | Stage 1: initial stop below the last close | Breakeven trigger | Stage 2: trail |
|---|---|---|---|---|
| **Short** | 2 weeks to 1 month | −min(max(2.0 σ √5 M, 4%), 25%) | +1.25 × the distance | 1.00 × the distance |
| **Medium** | 3 to 6 months | −min(max(2.0 σ √21 M, 7%), 25%) | +1.25 × | 1.15 × |
| **Long** | 1 year or more | −min(max(2.5 σ √21 M, 12%), 25%) | +1.50 × | 1.25 × |

Once the price has risen by the breakeven distance, stage two raises the stop to the entry and then trails it the trail distance below the highest close. Prices are at the last close, rounded to the exchange's tick (SGX's tiers, a cent in the US; London and crypto, which have no modelled tick, round to a cent, or a hundredth of a cent below 1): stops round down and the trigger up, so a rounded level is never tighter than the computed one.

- **Warnings.** An ex-dividend date within 10 trading days, with the mechanical drop at the open (the last dividend over the close); an earnings release within 15 trading days whose typical earnings-day move is larger than a horizon's stop, with the worst move on record.
- **What a stop cannot do.** A gap (earnings, ex-dividend, news) can open beyond any stop, and an order can fill below it. The planner's stops are separate from the position sizer's ATR stop, which is unchanged.

### What followed each tier (V5.2)

`radarRecordEngine.js` replays the radar over the stored years. For every past session with 200 closes behind it, the score and tier are recomputed by the radar engine's own functions from the history up to that day only (the dividends, the benchmark and the volatility as they stood then), so the last replayed day is today's live tier, which Gate 2 checks. Two questions are then asked of what followed:

- **Tiers.** The total return over the next 63 sessions (about three months) after each tier, against the same asset's average day, and the rank IC of the score (0-4) against it.
- **Stops.** Each horizon's two-stage stop, entered at every past close at that day's volatility and followed on closes for its hold (short 21 sessions, medium 126, long 252): how often the initial stop was hit, how often the breakeven trigger was reached, and how often a stopped-out price was back above the exit by the end of the hold.

On the 19 December 2026 snapshot (26 tradable assets, forward windows starting 8 July 2022 to 15 October 2026):

| Tier | Days | Next 63 sessions, average | Against the asset's average day | Up |
|---|---|---|---|---|
| **Healthy** | 9,413 | +7.2% | −1.6 points | 63% |
| **Neutral** | 4,435 | +7.2% | −0.3 points | 61% |
| **Dead Money** | 7,636 | +10.4% | +2.2 points | 63% |
| All scored days | | +8.3% | | |

The score's mean rank IC was −0.17, positive for 6 of the 26 assets and reliable for none. **Dead Money days were followed by slightly better three months than Healthy ones**: on this watchlist a tier described the past year and did not predict the next quarter. The site and the bot say exactly that.

| Stop | Typical distance | Hit within the hold | Of those, back above the exit by the end | Breakeven trigger reached |
|---|---|---|---|---|
| **Short** (1 month) | 9.5% | 20% | 56% | 23% |
| **Medium** (6 months) | 16.5% | 25% | 74% | 48% |
| **Long** (12 months) | 19.1% | 23% | 77% | 54% |

A quarter of medium stops were hit within six months, and three in four of those prices were back above where they were sold by the end: on these assets a stop more often marked an ordinary swing than a lasting fall. That is the cost side of a stop, published next to it.

- **Honest limits.** Overlapping windows share days, so five years hold only about fifteen independent three-month periods per asset, and the watchlist was chosen today with hindsight. The stops are replayed at ×1.00 (FRED's credit and rates pillars have no stored history), so in past stressed markets they were a little tighter than the live engine would set them and the hit rates lean high; they trigger on closes, so intraday lows and gaps are not counted. A day whose benchmark does not reach back three months cannot score the strength point and is left out: `ES3.SI` is downloaded with five years of closes since V5.2 (one before), so Singapore's record fills in from the next daily run.
- **Where it runs.** In the Web Worker (about 1.3 seconds for the watchlist, measured in Node); in Node for the export, which carries the pooled figures (`radarRecord`).

### Where it shows

- **Screener.** A *Decision Radar* filter (All, Healthy, Neutral, Dead Money, with counts) and, on each row, the tier with its score and a *Div trap* flag. The filter is in the URL as `radar=`, and since V5.2 it narrows the Leaderboard and Rotation too (before, it narrowed only the screener).
- **Compare.** A Decision Radar section under Trend: the tier (with the last three scores), the score with its four points, the trap check, and the **Two-Stage Stop Planner** with a Short, Medium and Long switch: each stage as a percentage and a tick price in the asset's own currency, with its warnings. Every value opens its derivation; a stop's derivation links to the macro regime. Since V5.2, two rows give the asset's own track record: what followed its current tier, and how often its medium stop was hit.
- **Leaderboard (V5.2).** A switch between the *Overview* columns and a *Decision Radar* set: tier, medium stop, score, dividend trap, trailing yield and trend, then 3-month relative strength and the short and long stops on a wide table. Every column sorts: the tier ranks Healthy first and breaks ties by score, traps sort first (a checked "No trap" before a yield too low to check), and stops sort tightest first. The header gives the pooled track record.
- **Portfolio (V5.2).** *This mix on the Decision Radar*: the allocation's weight in each tier as one bar, its weight in Dead Money and in possible dividend traps, and how far it would be below today's closes if every holding closed at its medium stop on the same day (Σ weight × stop, any index counted as unchanged and said so), with a row per holding. It reads the weights already in the URL (`p=`), so nothing new is stored; `portfolioRadarEngine.js` only adds up each holding's own radar metrics.
- **Telegram.** `/radar` lists the backdrop, the tiers (the weakest as "Weakest · Dead Money") and the possible traps, and since V5.2 ends with what happened next in the past; `/check` gives the tier, the checks passed, the trap and the medium two-stage stop with its warnings, in plain words; `/details` gives all three horizons as exact figures; the briefing and `/triggers` name Dead Money crossings and macro-regime changes. See [Telegram agent](telegram.md#telegram-agent).

**On 23 November 2026**, in a sell-off with the VIX curve inverted (and the VIX pillar alone until the first FRED run: Cautious, ×1.15), 6 of the 26 tradable assets were Healthy, 5 Neutral and 15 Dead Money; 5 were dividend traps (`BHP`, `D05.SI`, `U11.SI`, `AJBU.SI`, `A17U.SI`, with yields of 4.5% to 7.1%); and many medium and long stops of the coins and the chip makers sat at the 25% cap. DBS's medium stop was −12.2% (SGD 58.04), with the breakeven trigger at +15.3% (SGD 76.20).

---

## Market sensitivity and crowding

### Beta, R² and relative strength

Each asset is measured against its natural benchmark, which is already in the snapshot. No new requests are needed.

| Asset | Benchmark | Returns |
|---|---|---|
| US stocks and ETFs, US indices, `BHP` (a US-listed ADR) | `^GSPC` | daily |
| `CSPX.L` (London) | `^GSPC` | weekly: London and New York close hours apart |
| Singapore stocks and REITs | `^STI` | daily |
| `ETH-USD`, `AVAX-USD` | `BTC-USD` | daily (every day: crypto never closes) |
| `^GSPC`, `^STI`, `BTC-USD` | none: each is a benchmark | |

| Metric | Formula |
|---|---|
| **Beta** | `β = cov(rₐ, r_b) ÷ var(r_b)` on simple returns over the selected range, with a rough `β ± 2 × standard error` band |
| **R²** | `ρ²`: the share of the asset's variance the benchmark explains |
| **Idiosyncratic volatility** | standard deviation of the residuals `εₜ = rₐ − α − β·r_b` (dividing by n − 2), annualised |
| **Relative strength, 1M and 3M** | `(1 + asset return) ÷ (1 + benchmark return) − 1` over 30 and 91 calendar days, whatever the range |

Beta, R² and idiosyncratic volatility follow the time range, like correlation. A cross-session pair on `1M` or `3M` has too few weeks for weekly returns, so its beta is `N/A` with "choose 6M or longer" rather than a figure biased toward zero. Relative strength is a description, not a signal; its explanation says that stock closes include dividends while indices do not, which flatters a high-yield stock by roughly its dividends over the period.

On 21 November 2026, over the year: `VOO` had a beta of 0.99 with an R² of 99.6%, as a fund holding the index should. `MU` had a beta of 3.36 but an R² of only 32%, so most of its movement is its own (idiosyncratic volatility 70% a year). `CSPX.L`, measured weekly, had a beta of 0.83 and an R² of 91%.

### The portfolio's beta

The portfolio is measured against the S&P 500, converted into the portfolio currency so that currency moves are part of both sides. The comparison is daily when every holding trades in the US session and weekly otherwise. Each holding's beta is measured on the same dates, so `βp = Σ wᵢβᵢ` holds exactly and each holding's share is shown. Beta times 100% of capital is the **beta-adjusted exposure**: an equal mix of `MU`, `AMD`, `SNDK` and `ORCL` had a beta of 3.24, like holding 324% of the money in the index.

Weekly returns matter here too. Measured daily, the Singapore banks and REITs come out with a beta of 0.00 to the S&P 500, an artefact of closing twelve hours apart; weekly, it is 0.30.

### Concentration: one bet in disguise

The diversification ratio says how much mixing reduced volatility. It does not say whether several holdings are really the same bet. The concentration check does, from an eigen-decomposition of the portfolio's covariance matrix (Jacobi rotations, exact for these sizes):

- **Share of the largest common driver:** `λ₁ (v₁ · w)² ÷ wᵀSw`, the part of the portfolio's variance that comes from its first principal component.
- **Each holding's tie to that driver:** `corr(rᵢ, f₁) = v₁ᵢ √λ₁ ÷ σᵢ`, with the component oriented so that the portfolio is long it: a hedge shows a negative correlation.
- **Effective number of bets** (Pro mode): `exp(−Σ pₖ ln pₖ)`, where `pₖ` is each component's share of the variance (Meucci).
- **One crowded bet** when the driver explains at least 60% of the variance *and* at least two holdings correlate 0.8 or more with it. One holding alone is reported as carrying most of the risk instead. A first component on its own is a poor flag: it mostly measures which holding is the most volatile. `VOO`, `D05.SI`, `NEM`, `WMT` and `BTC-USD` score 87% with an average correlation of 0.13.

The check uses the **sample** covariance, not the Ledoit-Wolf one behind portfolio volatility: shrinkage pulls every correlation toward the average, which erases exactly the structure this check looks for.

| Portfolio, equal weights, 21 Nov 2026 | Driver's share | Result | Effective bets |
|---|---|---|---|
| `MU` `AMD` `SNDK` `ORCL` | 97% | **crowded:** `MU` and `SNDK` (0.92, 0.95); `AMD` 0.76 and `ORCL` 0.47 fall short | 1.15 |
| `BTC-USD` `ETH-USD` `AVAX-USD` | 100% | **crowded:** all three | 1.03 |
| `D05.SI` `U11.SI` `A17U.SI` `AJBU.SI` | 77% | **crowded:** the two banks | 1.73 |
| `XOM` `LLY` `WMT` `NEM` `CAT` `BRK-B` `CCJ` `WPM` | 86% | **crowded:** the miners, `NEM`, `CCJ` and `WPM` | 1.69 |
| `AMD` `D05.SI` `BTC-USD` | 87% | `AMD` carries most of the risk | 1.54 |
| `VOO` `XOM` `NEM` `WMT` `LLY` | 55% | diversified | 2.97 |

---

## Liquidity and tradability

From the last 20 completed sessions of the stored candles, whatever the time range. Yahoo's bid and ask are not used: outside market hours they are stale or empty.

| Metric | Formula |
|---|---|
| **Average volume** | mean of the last 20 daily volumes (crypto: Yahoo's volume is already in US dollars, so units are volume ÷ close) |
| **Average traded value** | mean of `closeₜ × volumeₜ` (crypto: the volume itself), shown with its US-dollar equivalent |
| **Amihud illiquidity** | `mean(|rₜ| ÷ traded valueₜ in USD)`, in basis points of price move per US$1 million traded |
| **Bid-ask spread (minimum)** | one tick ÷ the last close. SGX: S$0.001 below S$0.20, S$0.005 below S$1.00, S$0.01 from S$1.00. US: US$0.01 |
| **Range-based spread** (Pro mode) | Corwin–Schultz (2012) from daily highs and lows, for reference only |

**Why the spread is the tick floor, not Corwin–Schultz.** The plan was a Corwin–Schultz estimate floored at one tick. On real data that estimate was not credible. It assumes a day's range is volatility plus the spread, and in a volatile month it reads volatility as spread: 0.25% for `VOO`, 1.38% for `MU` (818 times its one-cent tick) and 1.0% for Bitcoin. Its median version and the Abdi–Ranaldo estimator swung between 0% and about 1% for the same large names. The tick floor, by contrast, is exact: no trade can happen between two price steps. So costs use the tick floor where the price grid is known (SGX and US), the range-based estimate is shown beside it with that explanation, and London and crypto have no spread figure rather than a misleading one.

What it shows on 21 November 2026:

- **For SGX REITs the price grid is the cost.** At S$2.12, one S$0.01 tick is 0.47% of the price, against about 0.002% for a US$400 stock. On the default US$10,000 account, the suggested 800 units of `J69U.SI` cost at least US$6.21 to buy and later sell, 14% of the amount the stop risks.
- **At retail size, volume is not the constraint.** Even the least traded asset on the watchlist, `J69U.SI`, trades about US$14.5 million a day. 1% of its average volume is about 88,000 units, roughly S$186,000.
- **Price impact differs a thousandfold.** Amihud illiquidity was 7.0 bp per US$1 million traded for `J69U.SI` against 0.02 bp for `MU`.

**In position sizing**, an eighth step caps the position at 5% of the 20-day average volume, rounded down to a whole lot. A position above 1% is flagged as large enough to move the price, and the explanation gives the days needed to exit at a fifth of each day's volume. The sizing table also gets a **spread cost** row: position value × minimum spread, set against the amount at risk.

---

## Trend regimes and their track record

V3 backtested the BUY / HOLD / SELL verdict and found it did not predict. V3.3 asked the follow-up question properly, with a rule agreed before looking: **if the Technical score, or any simple price-only alternative, had a real edge in some market regime, upgrade the score to it; if not, stop calling a description a recommendation.**

### The research (21 November 2026 snapshot)

The 26 tradable assets, every day from November 2022 to October 2026 with a full year of history behind it (26,656 asset-days), against the return over the next 21 and 63 sessions. Four candidate signals:

| Signal | Time-series rank IC, 21 sessions | First half · second half | 63 sessions | Cross-sectional IC, 63 sessions (t) |
|---|---|---|---|---|
| Technical score | −0.068 (positive for 7 of 26) | −0.158 · −0.045 | −0.141 | −0.105 (−1.36) |
| Distance from the 200-day average | −0.128 (3 of 26) | −0.257 · −0.140 | −0.218 | −0.113 (−1.29) |
| 12-1 momentum (12 months, skipping the last) | −0.080 (5 of 26) | −0.094 · −0.112 | −0.158 | +0.005 (0.05) |
| Volatility-adjusted 6-month momentum | −0.134 (3 of 26) | −0.225 · −0.155 | −0.172 | −0.074 (−0.96) |

- **Every signal pointed the wrong way, in both halves, at both horizons.** The only individually significant assets (|t| ≥ 2, counting overlapping windows once) were negative. Across assets, no signal reached |t| of 1.4.
- **The trend filter as a rule:** days above the 200-day average were followed by +1.99% over 21 sessions (56% up); days below it by **+3.31%** (61% up). A period that rewarded buying dips punished trend following.
- **Split by VIX regime,** the score's mean IC was −0.03 in normal markets, −0.16 in elevated ones and −0.005 in stressed ones (where only 3 assets had the 60 days needed). Stressed markets were 49 sessions in 18 short episodes: far too few to build a rule on.

**The decision:** no price-only edge, so no upgrade. The verdict, the Composite score and Confidence were retired, and the platform now says what the trend *is* rather than what to do about it.

### The five regimes

`src/engines/trendRegimeEngine.js` labels every asset, and every replayed day, from the indicators the site already computes:

| Regime | Rule |
|---|---|
| **Uptrend** | close ≥ SMA200 and EMA20 ≥ EMA50 |
| **Extended** | close ≥ SMA200 and RSI(14) > 70 (checked before the EMAs) |
| **Pullback** | close ≥ SMA200 but EMA20 < EMA50 |
| **Recovering** | close < SMA200 but EMA20 ≥ EMA50 |
| **Downtrend** | close < SMA200 and EMA20 < EMA50 |

The same function labels the live asset and every day of the replay, so the replay's last day reproduces today's label; a test checks that for all 30 assets. The **Technical** and **Fundamental** scores stay, as separate readouts: they describe the chart and the business, and they are never blended into a single rating.

### What followed each regime

The backtest replays each label over every past day and reports the average return over the next 21 sessions, overall and within each VIX regime (pooled over the 30 assets, November 2022 to October 2026):

| Regime | Days | All markets | Price higher | Normal VIX | Elevated | Stressed |
|---|---|---|---|---|---|---|
| Uptrend | 16,105 | +1.86% | 57.7% | +1.61% | +2.54% | +4.39% |
| Extended | 2,927 | +2.83% | 60.2% | +3.03% | +1.63% | −3.01% (44 days) |
| Pullback | 3,297 | +0.89% | 56.1% | +0.47% | +1.90% | +3.18% |
| Recovering | 1,329 | +3.02% | 58.5% | +2.45% | +3.71% | +5.84% |
| Downtrend | 6,435 | **+3.34%** | 61.7% | +1.33% | +6.73% | +8.05% |
| All days | 30,093 | +2.21% | | +1.63% | +3.64% | +5.81% |

Downtrend days were followed by the best returns, and stressed markets by the best of all: the opposite of what a trend label would suggest, and the reason no label is presented as advice.

Where it is shown:

- A **Trend** section heads every column of the comparison: the regime, how far the price is from its 200-day average with its RSI, and **What followed (backtest)** for that asset's current regime against all its days. Pro mode adds the **Technical score track record**: its rank IC, and the highest and lowest third of days by score against the average day.
- The leaderboard ranks by regime and then by 3-month relative strength, and its header carries the pooled table above in one line.
- The screener, the command palette and the URL filter by regime (`?trend=uptrend`).
- Nothing about it is coloured as good or bad in the record, and nothing was tuned to it.

### What is deliberately not tested: the Fundamental score

Free data has only *today's* fundamentals. Scoring 2022 with 2026 accounts would leak the future into the test (look-ahead bias), so the backtest covers the price-based readouts only, and the trace says so.

---

## Crash replays

Volatility and VaR summarise ordinary days. The Portfolio sandbox also replays the current allocation through four real sell-offs, each from an S&P 500 closing high to its closing low, taken from the index's own history (a test checks that each window starts at the highest close and ends at the lowest close inside it):

| Window | Dates | S&P 500 (USD) |
|---|---|---|
| 2022 rate-hike bear market | 3 Jan 2022 → 12 Oct 2022 | −25.4% |
| Aug 2024 yen carry unwind | 16 Jul 2024 → 5 Aug 2024 | −8.5% |
| 2025 tariff shock | 19 Feb 2025 → 8 Apr 2025 | −18.9% |
| Autumn 2026 sell-off | 6 Oct 2026 → latest close | ongoing (−11.6% on 20 Nov 2026) |

`src/engines/crashReplayEngine.js`, for each window:

1. **Buy and hold** at the exact weights at the first day's close: no rebalancing, no fees; closes are dividend-adjusted.
2. **Base currency.** Every price is converted at that day's USD/SGD rate, so the currency move is part of the result. Without a stored FX history, today's rate is used and the trace says the currency move is left out.
3. **Different calendars.** The replay steps through every date on which a holding or the S&P 500 traded; a holding that did not trade that day keeps its last close.
4. `Valueₜ = Σ wᵢ × Pᵢ,ₜ ÷ Pᵢ,start`; the return is `Value_end − 1`, and each holding's contribution `wᵢ × (Pᵢ,end ÷ Pᵢ,start − 1)` adds up to it exactly.
5. **Maximum drawdown** (with the dates of the high and the low), the **worst single date**, and the **S&P 500** replayed the same way in the same currency, with the difference in points.

**Missing history is handled out loud.** `SNDK` only trades from 13 February 2025. In the two earlier windows it is left out and the other weights are scaled up to 100%, and the card, the summary, the steps and the raw inputs all say so: "SNDK (20%) has no prices before 13 Feb 2025, so it is left out of this window and the other weights are scaled up ×1.25 to add to 100%."

An example in SGD, `SNDK` 20% · `MU` 20% · `D05.SI` 30% · `BTC-USD` 10% · `VOO` 20%:

| Window | This mix | S&P 500 (SGD) | Max drawdown | Worst day |
|---|---|---|---|---|
| 2022 bear market (SNDK left out) | −20.1% | −20.4% | −26.8% | −3.8% (4 Mar 2022) |
| Aug 2024 yen unwind (SNDK left out) | −16.3% | −9.7% | −16.3% | −5.0% (5 Aug 2024) |
| 2025 tariff shock | −23.7% | −18.3% | −24.4% | −9.4% (4 Apr 2025) |
| Autumn 2026 (ongoing) | −30.4% | −10.8% | −30.7% | −8.0% (5 Nov 2026) |

In SGD the S&P 500 lost 20.4% in 2022 rather than 25.4%: the US dollar rose from S$1.348 to S$1.439 over the window. The replays are small (eight holdings, four windows, a few hundred dates), so they run on the main thread, cached on the weights and the currency; they ignore the time range. Pro mode adds a table of each holding's contribution in each window.

**The ongoing window caps itself** (V3.4). Until the S&P 500 closes above its 6 October 2026 high, the autumn 2026 window runs to the latest close and is marked ongoing. From the first close above that high, it ends at the lowest close in between, stops changing, and its card and trace say on which day the index recovered. The same rule applies to any window with no fixed end.

The windows were picked after the fact from the S&P 500's own highs and lows. The replay shows how this mix behaved in those falls, not how it will behave in the next one, and every trace says so.

---

## Sector rotation

The **Rotation** tab (`?view=rotation`) asks which parts of the watchlist the market has been favouring. `src/engines/rotationEngine.js` gives each of the 26 tradable assets (indices are left out) two relative strengths, `(1 + asset return) ÷ (1 + benchmark return) − 1`, over 91 days (across) and 30 days (up):

| Quadrant | RS 3M | RS 1M | Reading |
|---|---|---|---|
| **Leading** | ≥ 0 | ≥ 0 | ahead over both spans |
| **Weakening** | ≥ 0 | < 0 | ahead over three months, behind over the last one |
| **Lagging** | < 0 | < 0 | behind over both |
| **Improving** | < 0 | ≥ 0 | behind over three months, ahead over the last one |

- **Benchmark.** By default, the **S&P 500 in USD** for everything, so the whole watchlist sits on one scale; SGD prices are converted at each day's USD/SGD rate, so a stronger or weaker Singapore dollar is part of an SGX asset's result, as it is for a US-dollar investor. `?rs=own` measures each asset against **its own market** (S&P 500, STI or Bitcoin), exactly as the factor engine does; a test checks the two agree to the last digit, and Bitcoin, its own benchmark, shows `N/A`.
- **Groups.** A fixed map puts the watchlist into 11 themes (Tech & semis, Broad US, Financials, Energy & uranium, Gold & metals, Defensives, Industrials, SG banks, SG REITs, SG other, Crypto); a ticker added later falls back to its Yahoo sector. A group sits at the **median** of its members, so one outlier cannot drag it.
- **On screen.** One quadrant chart, of the groups or of the assets (crowded labels are left off and listed, and every dot has a tooltip), and two tables that say the same in words: the groups with their medians and members, and every asset with its quadrant and trend regime. Every value opens its working. The screener filters apply to the assets shown; a group's position always uses all its members.

On 20 November 2026, against the S&P 500 in USD: **Leading**: Defensives (3M +28.2%), Financials (+17.0%), SG other (+10.1%), SG REITs (+3.6%) and Broad US (+1.4%). **Lagging**: Industrials (−31.4%), Tech & semis (−23.0%, with `TSLA` the one member Leading), Gold & metals (−21.4%), Crypto (−16.6%), Energy & uranium (−14.4%) and SG banks (−4.1%). Against their own markets the SG banks become Weakening, ahead of the STI over three months but behind it over the last one.

A description of the past one and three months, not a signal: the research above found that momentum did not predict the next month on this watchlist. The one-month span sits inside the three-month one, so the two are not independent.

---

## Five-year record (V6.0)

A row of Compare, under its own heading, that uses every stored close (up to five years) whatever the time range. Both tables open in the derivation and download as CSV (ISO dates, percent figures).

### Big falls and recoveries

`src/engines/drawdownEngine.js` lists every fall from a closing high at least as deep as the threshold for the kind of asset: **15% for a stock, 10% for a fund or an index, 30% for a coin**, so ordinary wobbles are left out.

- A fall starts at a closing high, runs to the lowest close after it, and ends on the first close at or above that high again. One still under its high at the last close is *ongoing*.
- For each: the high and the low (dates), the fall, the sessions down, the date back at the high, and the sessions from high to high.
- The row shows the deepest fall in the history (the maximum drawdown, recovered or not), how many falls, the typical time back to the high (the median of the recovered ones), and where the last close stands. It is marked *caution* while the asset is in a fall as deep as the threshold.
- AMD on the 19 December 2026 snapshot: six falls of 15% or more, the deepest −63.8% (high 27 Dec 2021, low 14 Oct 2022, 515 sessions to get back), a typical 115 sessions back, and now 21.9% below its high of 6 Oct 2026.

Closes only, dividend-adjusted, so intraday lows were deeper, and a fall that began before the history starts is measured from the first stored close. The falls describe the past: they do not say whether or when the next one comes, or how long it would last.

### Every past earnings move

The typical earnings-day move ([Event risk](#event-risk)) now carries the table behind it: every release in the stored history, newest first, with its timing, the two closes compared, the move, and its size against the typical move, plus how many went up and how many down. AMD: 20 releases, 9 up and 11 down; the +18.6% after the release of 5 May 2026 was 2.8× its typical move.

## Portfolio income (V6.0)

The Portfolio tab says what the mix paid out over the past year, and when (`src/engines/incomeEngine.js`):

- **Per holding:** its trailing 12-month dividend yield (the Decision Radar's figure: dividends with an ex-date in the 365 days to the last close, over that close), the months its ex-dates fell in, the last payment, and the next ex-date (Yahoo's, or estimated from the payment rhythm, as the event layer does).
- **The mix:** the weighted trailing yield, Σ weight × yield with the weights scaled to 100% (a holding that paid nothing counts as 0%), and a 12-month calendar of who went ex-dividend in each month.
- Yields are ratios, so holdings in USD and SGD add up without converting currencies. It describes the past only: a yield is last year's dividends over today's price.

The Leaderboard and the Portfolio tab each have a **Download CSV** button (the table as filtered and sorted; one row per holding with every figure of the tab). Cells that a spreadsheet would read as a formula (`=`, `+`, `-`, `@`) are prefixed with an apostrophe.

## The mathematics

All scores are 0 to 100. Thresholds are **anchor points with straight-line interpolation between them**, clamped at the ends, so a small change in an input never causes a cliff-edge change in a score. The risk model, event risk and the backtest have their own sections above.

### Technical indicators (completed daily candles, full year)

| Indicator | Formula |
|---|---|
| SMA(n) | mean of the last n closes (n = 50, 200) |
| EMA(n) | `k = 2 ÷ (n + 1)`; seed = SMA of the first n closes; `EMAₜ = Cₜ·k + EMAₜ₋₁·(1 − k)` |
| MACD | line = EMA12 − EMA26; signal = EMA9 of the line; histogram = line − signal |
| RSI(14) | Wilder smoothing: first averages are simple means of 14 changes, then `avg = (prev·13 + today) ÷ 14`; `RSI = 100 − 100 ÷ (1 + avgGain ÷ avgLoss)` |
| ATR(14) | `TR = max(H − L, |H − Cₜ₋₁|, |L − Cₜ₋₁|)`; first ATR = mean of 14 TRs, then Wilder smoothing |
| 52-week position | `(Close − Low₅₂) ÷ (High₅₂ − Low₅₂)` |

### Period statistics (the selected time range)

| Statistic | Formula |
|---|---|
| Period return | `Last close ÷ First close − 1` |
| Volatility | sample standard deviation of daily log returns × √252 (√365 for crypto); needs 10 returns |
| Maximum drawdown | the worst `Close ÷ running peak − 1`; the trace also gives the gain needed to recover, `1 ÷ (1 + drawdown) − 1` |
| Position in period range | `(Last close − Lowest close) ÷ (Highest close − Lowest close)` |

### Technical score

| Component | Weight | Sub-score |
|---|---|---|
| Trend | 40% | Close > SMA200: 40 pts · EMA20 > EMA50: 30 pts · Close > EMA50: 30 pts |
| MACD | 25% | line > signal: 50 pts · line > 0: 30 pts · histogram above its value 3 sessions ago: 20 pts |
| RSI | 20% | anchors (RSI → score): 0→30, 30→40, 50→60, 60→80, 70→60, 80→30, 100→10 |
| 52-week position | 15% | position × 100 |

Volatility is deliberately not scored: it already shrinks the position through the ATR stop, and counting it twice would double the penalty.

### Fundamental score: one profile per kind of business

**Corporate** (every sector except the two below)

| Metric | Weight | Anchors (value → score) |
|---|---|---|
| EV/EBITDA | 25% | ≤8→100, 15→60, 25→25, ≥40→0 |
| Operating margin | 20% | ≤0%→0, 10%→50, ≥30%→100 |
| FCF yield | 20% | ≤0%→0, 2%→40, 5%→80, ≥8%→100 |
| Debt/Equity | 15% | ≤0.3→100, 1.0→60, 2.0→20, ≥3.0→0 |
| ROE | 10% | ≤0%→0, 10%→50, ≥25%→100 |
| Forward P/E | 10% | ≤12→100, 20→60, 35→20, ≥50→0 |

**Financial** (sector = Financial Services: banks, insurers and asset managers such as `BLK` and `BRK-B`)

| Metric | Weight | Anchors |
|---|---|---|
| ROE | 35% | ≤5%→0, 10%→50, ≥16%→100 |
| Price-to-Book | 30% | ≤0.8→100, 1.5→60, 2.5→20, ≥3.5→0 |
| Net margin | 20% | ≤10%→0, 20%→50, ≥35%→100 |
| Trailing P/E | 15% | ≤8→100, 12→70, 18→30, ≥25→0 |

EV/EBITDA, operating margin, FCF yield and Debt/Equity are not used for financial companies, with the reason shown: for banks and insurers, deposits, borrowings and reserves are raw material, and interest is part of the business rather than a financing cost.

**REIT** (sector = Real Estate)

| Metric | Weight | Anchors |
|---|---|---|
| Price-to-Book (P/NAV) | 35% | ≤0.8→100, 1.0→70, 1.3→30, ≥1.6→0 |
| Dividend yield (TTM) | 30% | ≤2%→0, 4%→50, ≥6%→100 |
| Gearing (debt ÷ assets) | 25% | ≤30%→100, 40%→50, ≥50%→0 (50% is the MAS leverage cap) |
| Operating margin | 10% | ≤30%→0, ≥65%→100 |

**ETF**, **Index** and **Crypto** have no accounts of their own, so they have no fundamental score, and every company measure is `N/A` with a reason that names the asset class. An ETF is a basket of companies (its trailing distribution yield is shown for context); an index is a calculated level; crypto has no earnings, balance sheet or cash flow (its market cap is shown for context).

Rules common to all profiles:

- A zero or negative denominator (EBITDA ≤ 0, equity ≤ 0, negative P/E) gives `N/A` with a reason, never a score.
- A missing metric is dropped and the remaining weights are renormalised. Below 50% coverage the score is `N/A`.
- If the trading and reporting currencies differ, ratios that mix them are converted (USD/SGD) or reported as `N/A`.

### Trend regime

- **Rule:** close against SMA200, then RSI(14) > 70 (Extended, above the average only), then EMA20 against EMA50; see [the five regimes](#the-five-regimes).
- **Not a forecast and not an input:** the regime moves no score and no position size. Headline tone, the projection, the risk figures, events, the backtest, the crash replays, rotation and the portfolio statistics are not inputs to it either.
- **Retired in V3.3:** the Composite score (the average of the Technical and Fundamental scores), the BUY / HOLD / SELL bands and their guardrails, and Confidence. The backtest showed the bands did not predict, and a blended number implied a single answer the evidence did not support.

### Position sizing

Inputs: account equity `A`, risk per trade `r`, entry `E`, ATR multiple `m`.

1. `Stop = E − m × ATR(14)`
2. `R = E − Stop` (risk per unit, "1R")
3. `B = A × r` (risk budget, converted into the asset's currency)
4. `Raw units = B ÷ R`
5. `Haircut = 1 ÷ √(1 + (n − 1) × max(0, ρ̄))`
6. `Units = raw × haircut`, rounded **down** to the lot size (100 on SGX, 1 in the US, 0.000001 for crypto)
7. Cap: position value ≤ maximum position % of the account
8. Liquidity cap: units ≤ 5% of the 20-day average volume, rounded down to a lot (flagged above 1%)
9. Outputs: units, position value, amount at risk, 2R target (`E + 2R`)
10. Checks beside them: position VaR and CVaR (one bad day, from history), gap risk (the worst earnings-day fall, when a release is known), the share of daily volume, and the round-trip spread cost (position value × one tick ÷ price)

**Sizing is risk control, not a view on direction.** Until V3.3 a HOLD halved the size and a SELL zeroed it; with the verdict retired the size depends only on the stop, the budget, the haircut and the caps, and the risk sandbox says which of them set it.

An **index** is never sized: it cannot be bought directly, and the sizing table says so and points to a fund that tracks it. ETFs are sized in shares, like stocks.

**Why the haircut has that shape.** Take `n` equally sized positions, each with risk `σ`, and average pairwise correlation `ρ̄`. Their combined variance is `σ²(n + n(n − 1)ρ̄)`, against `σ²n` if they were independent. Scaling each position by `1 ÷ √(1 + (n − 1)ρ̄)` brings the combined variance back to `σ²n`. Three assets at `ρ̄ = 0.8` are each cut to 62% of their size. Negative correlation is floored at zero: a hedge never increases a position.

### Correlation

Pearson correlation of log returns, computed only on dates when both assets traded (stocks skip weekends, crypto does not, and US and Singapore holidays differ), over the selected time range. Pairs in the same session use daily returns; pairs in different sessions use weekly returns (see [weekly returns](#weekly-returns-across-time-zones)). `|ρ| ≥ 0.80` raises a red alert and `0.60 – 0.80` an amber one.
