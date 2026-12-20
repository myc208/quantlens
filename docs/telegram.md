# Telegram: briefing, alerts and agent

[README](../README.md) · [Architecture](architecture.md) · [Data pipeline](data-pipeline.md) · [Methodology](methodology.md) · [Telegram](telegram.md) · [Testing and CI](testing.md) · [Design notes](design-notes.md) · [Maintenance](../MAINTENANCE.md)

The daily briefing, (V6.0) the hourly major-news and market-shock alerts and the private holdings alerts, and the Telegram agent. Setup of the agent itself: [worker/README.md](../worker/README.md).

---

## Daily Telegram briefing

After each scheduled refresh, a short message arrives in one or more Telegram chats. It is optional and off until two repository secrets exist.

### Setup

1. Create a bot with [@BotFather](https://t.me/BotFather) and copy its token.
2. Send the bot one message from each chat that should receive the briefing (or add the bot to a group or channel), then find each chat id, for example from `https://api.telegram.org/bot<token>/getUpdates`.
3. In the repository: **Settings → Secrets and variables → Actions → New repository secret**, add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.

`TELEGRAM_CHAT_ID` holds one chat id or several separated by commas:

```
123456789, -1001234567890, @my_public_channel
```

- Spaces around each entry are stripped, empty entries are ignored and a repeated id is sent to once.
- An entry that is not a chat id (a number, negative for groups and channels, or a public `@channel` name) is skipped. The warning gives the **count** of skipped entries, never their text.
- Each chat gets the same message, built once. A chat that fails (the bot was blocked, the id is wrong) does not stop the others.

Nothing else is configured. The next scheduled or manually dispatched refresh sends the first briefing.

### What it says

Risk first, signal only: nothing is printed just to say nothing happened. Since V5.1 it is written for someone who is not a quant: the trend regimes become "heading up", "dipping", "climbing back" or "heading down", a move is judged against the asset's own volatility ("normal for it", "big for it") instead of in σ, and the market regime is a mood with what it means. The figures behind every word are unchanged, and the bot's `/details` and `/regime` still show them. On weekdays (the run of Friday 18 December 2026, from that day's snapshot against the one before, as V5.2 writes it):

```
QuantLens daily briefing · Fri 18 Dec 2026
🟡 Market mood: a bit jumpy · traders are starting to pay up for protection

⚡ Worth knowing today
• Trend changes (held two closes): C6L.SI dipping → heading up
• Headline tone: NEM turned neutral (+0.69 → 0.00)
   (its newest headline)
• Headline tone: BRK-B more positive (+0.16 → +0.64)
   (its newest headline)
• Headline tone: LLY less positive (+0.55 → +0.17)
   (its newest headline)

US / Global · 4 heading up · 3 dipping · 10 heading down
Heading up (vs S&P 500 over 3 months): LLY +26.8% · WMT +20.5% · BRK-B +16.3% · 1 more
Heading down (vs S&P 500 over 3 months): SNDK −47.6% · CAT −24.5% · CCJ −23.2% · 7 more

SGX · 1 heading up · 5 heading down
Heading up (vs STI over 3 months): C6L.SI +26.7%
Heading down (vs STI over 3 months): D05.SI −6.8% · U11.SI −5.5% · A17U.SI +6.3% · 2 more
Movers: D05.SI −2.0% (bigger than usual)

Crypto (24/7) · 3 heading down
Heading down (vs BTC over 3 months): ETH-USD −2.6% · AVAX-USD +31.5% · BTC-USD

Next 30 days
Closures: SGX closes 12:00 PM SGT Thu 24 Dec · US closes 1:00 PM ET Thu 24 Dec · SGX closed Fri 25 Dec (Christmas Day) · US closed Fri 25 Dec (Christmas Day)
Macro: FOMC minutes Wed 30 Dec · US CPI (December) Wed 13 Jan
Earnings: BLK ~14 Jan ±2.9% (worst −5.9%)
Ex-dividend: VOO ~30 Dec · ORCL 8 Jan · MU ~13 Jan

Where things stand: 5 heading up · 3 dipping · 18 heading down
✅ 30/30 fresh · Open QuantLens · Run log
This describes what prices have already done. It does not predict returns, and it is not financial advice.
```

Two days before an FOMC meeting the ⚡ block leads with the macro calendar, in New York and Singapore time:

```
⚡ Worth knowing today
• FOMC rate decision (+ projections): Wed 9 Dec 2:00 PM ET · Thu 3:00 AM SGT · in 20 h
• US CPI (November): Thu 10 Dec 8:30 AM ET · Thu 9:30 PM SGT · in 39 h
```

Saturday and Sunday runs (by UTC day) carry no new equity session, so they send the week-ahead edition instead of repeating Friday (the run of Sunday 13 December 2026):

```
QuantLens · week ahead · Sun 13 Dec 2026
🟡 Market mood (Friday close): a bit jumpy · traders are starting to pay up for protection

⚡ Worth knowing today
• Headline tone: MU turned positive (−0.46 → +0.26)
   (its newest headline)
• Headline tone: ORCL turned negative (+0.47 → −0.15)
   (its newest headline)
• Headline tone: SNDK turned positive (−0.21 → +0.33)
   (its newest headline)

Next 7 days
• Mon 14 Dec: ORCL earnings, after the close · ±9.2% (worst −13.5%)
• Thu 17 Dec: MU earnings, after the close · ±5.8% (worst −16.2%)

Next 30 days watch
Macro: FOMC minutes Wed 30 Dec
Ex-dividend: VOO ~30 Dec · ORCL ~8 Jan

Weekend crypto check (UTC day to 12 Dec)
BTC-USD +1.4% (normal for it) · heading down
ETH-USD +0.6% (normal for it) · heading down · −6.3% vs Bitcoin over 3 months
AVAX-USD +0.6% (normal for it) · heading down · +25.4% vs Bitcoin over 3 months

Crypto: 3 heading down
✅ 30/30 fresh · Open QuantLens · Run log
This describes what prices have already done. It does not predict returns, and it is not financial advice.
```

(Headlines omitted here.)

Since V5.2 the block is headed "Worth knowing today", not "What happened today", because it also lists what is about to happen (an FOMC decision or a CPI release within 48 hours), and a tone line says which way the tone moved ("BRK-B more positive") rather than "positive → positive".

**The ⚡ block** appears only when at least one of these fires, in this order:

| Trigger | Fires when | Not repeated |
|---|---|---|
| **Macro** | an FOMC rate decision or a CPI release is within 48 hours (inclusive at exactly 48 h). Minutes and the meeting without a decision are listed ahead, never triggers | — |
| **VIX curve** | the first session of an inversion (`invertedStreak` 1), or the first session out of one | once per session: a weekend does not repeat Friday's |
| **Market backdrop** (V5.2) | the [Decision Radar's macro regime](methodology.md#the-macro-regime-three-pillars) changed state (Calm, Cautious, Stressed) with as many pillars read as the day before, so a pillar coming back after a FRED outage is not a change. The line names the warning that came on or went off, in words, and the stops' new room: "Market backdrop: calm → cautious · warning on: options traders nervous · stops now get ×1.15 room" | once per snapshot, by comparing with the previous one |
| **Big moves** | a tradable asset's latest session moved more than 2.5σ, measured as `ln(Cₜ ÷ Cₜ₋₁) ÷ σₜ₋₁` against the EWMA volatility known the day before (exactly the bootstrap's filtered residual, so the briefing and the simulator agree), **or** by at least 10% for a stock, 15% for crypto or 5% for an ETF, whatever σ says. A move caught only by its size is marked "and past 10%". Up to five, ranked by how far past its trigger each is | once per new session, by comparing with the previous snapshot; on a US holiday US names simply have no new session |
| **Trend changes** (trend flips) | a tradable asset crossed its 200-day average or its 20/50-day EMA cross, and the new state held for a second close. RSI alone (Uptrend ↔ Extended) is never a flip. 200-day crossings first, up to four | it fires on the confirming session only, which is a new session once |
| **Dead Money crossings** (V5.2) | a tradable asset's Decision Radar tier moved into Dead Money (the latest session is Dead Money and the two before it were not; Dead Money already needs three failing sessions, so it is confirmed the day it appears) or out of it, once the last two sessions are not Dead Money. A one-session pop out and back is neither. Healthy ↔ Neutral is never a trigger. Into first, up to four, in the form "AMD dropped to Dead Money (0 of 4 checks)" or "C6L.SI out of Dead Money, now Neutral (2 of 4)" | once per new session; crypto only at weekends |
| **Earnings** | a tradable stock reports within 5 trading days, counted with the market's holidays from the macro calendar (weekdays only; the weekend edition lists the week ahead instead) | a countdown, by design |
| **Tone** | a tradable asset's headline tone flipped sign or moved by 0.25, fresh news only, at most three, each with its headline | once per snapshot |

Measured over 2023 to 2026, a move beyond 2.5σ happened on about 42% of weekdays, so on most days the block is not there at all.

**Why a size rule as well (V3.4).** In a long sell-off the EWMA volatility inflates, and a crash can land under 2.5σ. Over five years of the watchlist, the size rule adds about 15 asset-days a year (10% is about the 99.3rd percentile of daily stock moves, 15% the 99.5th of crypto; ETFs never move 10%, so they get 5%). It would have caught AMD's −13.2% on 20 November 2026 (−2.1σ), and SNDK's −15.0% (−1.8σ) and MU's −10.0% (−1.4σ) on 10 April 2025, the day after the tariff pause. Honestly, it is mostly about SNDK's chronic volatility (45 of the 76 extra asset-days) and more often a rise than a fall.

**Why only Dead Money crossings (V5.2).** Replayed over the last year of the watchlist, any change of tier happens about 2.4 times a session across the 26 tradable assets, and 1.8 times even when it must hold two closes: more often than trend flips (1.1), and mostly Healthy ↔ Neutral, which comes and goes about every two weeks for an asset. Crossings into or out of Dead Money happen about 0.8 times a session, so only they are alerted; the rest stays on the site and in `/radar`. Replaying 9 to 19 December 2026: AMD into Dead Money and CSPX.L out of it on 9 December, calm → cautious (options traders nervous) and C6L.SI out of Dead Money on 11 December, and cautious → calm on 17 December.

**Why trend flips wait for a second close.** Across the watchlist, the 200-day or EMA state changes about 13 times per asset-year, and 38% of those changes reverse within five sessions. Waiting one close removes the one-day blips and leaves about one flip a weekday across the 26 tradable assets. A flip confirmed on a day the job did not run is not reported later.

**The body:**

| Part | Rule |
|---|---|
| **Mood** | One line under the title: the market regime from the VIX curve in words, 🟢 calm, 🟡 a bit jumpy or 🔴 nervous (with the run length), and what it means for a holder. The VIX levels are left to the bot's `/regime` and `/details`. At weekends it names the session it describes ("Friday close"). |
| **Buckets** | US / Global (US and London listings), SGX, Crypto (24/7). Indices are not tradable and appear nowhere. Each bucket: its trend tally in words (regimes with no asset are left out), then the **heading up** names (Uptrend) by 3-month relative strength against the bucket's benchmark, strongest first, and the **heading down** names (Downtrend), weakest first (three each, with a count of the rest), and two movers at 1.5σ or more that are not already triggers and had a new session, each with how big the move was for it. A line with nothing to show is left out. |
| **Next 30 days** | Closures within 7 days; FOMC decisions and minutes and CPI releases not already triggered; earnings not already triggered, with the typical and worst move; ex-dividend dates (`~` marks an estimate). |
| **Week ahead** | Saturday and Sunday: no equity regimes or movers. The next 7 days in date order (closures, macro events with their New York and Singapore times, earnings, ex-dividends), or one line naming the next FOMC or CPI when the week is quiet; the next 30 days; and the crypto market with each coin's trend regime, whose latest completed UTC day is Friday's on the Saturday run and Saturday's on the Sunday run. |
| **Footer** | "Where things stand": the trend tally of tradable assets (crypto only at weekends), one status line with the links, a warning if the macro calendar is running out, and the disclaimer. |
| **Failures** | A failed step moves to the top, where it cannot be missed. A failed check withholds the regime and the signals, because that data was not published; a failed refresh reports the last good snapshot and says so. |

The message is shortened from the bottom of the body if it ever approached Telegram's limit, never from the footer.

### How it is built

- **One source of truth for the signals.** The trend regimes and their last three sessions, the Technical and Fundamental scores, the moves in σ, 3-month relative strength and the earnings and ex-dividend dates come from the site's own JavaScript engines, run in Node.js by `scripts/signals.mjs` over the same snapshot. Re-implementing them in Python would create a second copy that could quietly disagree with the site. The regime and the macro calendar are read straight from the snapshot, so they reach the message even if Node.js is missing.
- **No new dependencies.** The message is sent with Python's `urllib.request` to the Bot API's `sendMessage`, formatted as MarkdownV2 with every special character escaped. If Telegram rejects the formatting for a chat, the same content is resent to that chat as plain text.
- **The status is real.** The briefing is the last step of the refresh job and runs whatever happened before it (`if: always()`). Each earlier step's outcome is passed in as an environment variable, so the message reports the gates and the commit, not just the fetch.
- **Least exposure.** The two secrets are given to the briefing step only, not to the steps that run third-party data code.
- **Chat ids never reach the log.** GitHub masks a secret's whole value in logs, but not the pieces of it after a split, so a single id echoed back would be visible to anyone who can read the run. Every log line names a chat as **`recipient 2 of 3`**, and every error text from Telegram is scrubbed of the token and of every chat id before it is printed. Tests assert both.
- **It can never break the pipeline.** Missing secrets (local runs, pull requests, forks) skip it silently. An unreachable API, a bad token, a failed chat or an unexpected error is a warning; network errors, rate limits and server errors get one retry per chat. The result is `sent`, `sent-plain`, `partial` (some chats) or `failed`, the command always exits 0, and the step is also marked `continue-on-error`, so the deployment never waits on Telegram.

---

### New in the briefing (V6.0)

- **Earnings reactions** in the ⚡ block: a stock whose last close was its earnings reaction session, against its typical move from the releases before ("MU +12.4% (2.1× its typical ±5.9%)").
- **Alerts sent in the last 24 hours** by the hourly news watch, one line, with a pointer to `/alerts`.
- **The Sunday edition** (the weekend run that lands on a Sunday in Singapore) adds *the week in review* to the week ahead: the three biggest risers and fallers of the week (a move of at least 2%), Decision Radar tier and trend regime changes since the last close a week earlier, and the week's alerts.

The same records feed the site's *since the last snapshot* strip above every view, so the site, the briefing and `/triggers` cannot disagree.

## Major-news and market-shock alerts (V6.0)

`scripts/news_watch.py`, run every hour on weekdays and every six hours at weekends by `news-watch.yml`, sends a Telegram alert when news that can move an asset a lot is confirmed, or when the market as a whole falls hard. It is built to fire rarely.

**A story is a candidate** when its title names the company (an alias in `scripts/news_watch.json`; an alias in capitals such as `AMD` matches in capitals only), reports one of nine event types (fraud or criminal charges; a bankruptcy or default; a trading halt or delisting; a guidance cut or profit warning; a dividend cut or suspension; an investigation or raid; an export ban or sanctions; a leadership exit; a recall, accident or failed trial) or a crash ("plunges", "worst day"), and is not a question, a speculation, a listicle, a look back, a law-firm advert or a hedged report. It must be at most 72 hours old.

**It becomes an alert when the evidence is strong enough:**

| Story | Needs |
|---|---|
| Fraud or charges, bankruptcy or default, a halt or delisting ("grave") | the market agrees, **or** a second separately written headline |
| Any other event type | the market agrees, **or** three separately written headlines |
| A crash word alone | the market agrees **and** a second separately written headline |

*The market agrees* when the session after the story fell beyond 2.5σ (the risk engine's EWMA forecast) or by the briefing's size rule (10% stocks, 15% crypto); for a related name, which has no σ here, 5%. *Separately written* means a different headline after the pipeline's de-duplication, so syndicated copies count once. **Critical** when the market agrees and the type is grave or the fall is at least twice its trigger; **major** otherwise. A critical alert always sounds; a major one arrives silently during quiet hours (23:00-07:00 Singapore time by default). One news alert per asset in 72 hours, unless a grave type follows a lesser one.

**Market shocks:** the S&P 500, the Nasdaq or the STI down 3% on the day (5%: critical), Bitcoin down 10% (15%), or the VIX at 30 or more and up 20% on the day (45 or more: critical). Once per symbol, severity and session.

**Related names** (Nvidia, TSMC, Apple, Microsoft, Amazon) are not on the watchlist, but their news moves names that are. Their alerts list the watchlist assets beside them with the day's move; that list is a hand-kept judgement, not a measured correlation.

**Gemini as a second check, optional.** With `GEMINI_API_KEY` set, a news alert is shown to Gemini before it is sent. Gemini may only *dismiss* one (never raise, add or reword one); without the key, or when it fails, the rules decide alone. Headline tone (VADER) is shown but is never evidence: it scores "Exxon files for bankruptcy" 0.0.

**Where the results go.**

- Telegram, to the briefing's chats (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`). Without them, alerts are recorded but not sent.
- `data/alerts.json` on the default branch, committed only when an alert fires: the site's alert strip, the briefing's alert line and `/alerts` read it.
- `news.json`, force-pushed every run as the one commit of the `live` branch, so the hourly refresh never adds history to the default branch: the News tab and `/news` read it.

The scan runs with no secrets; Telegram and Gemini are given only to the step that sends. Repository variables, all optional: `QUANTLENS_ALERT_TZ` (default `Asia/Singapore`), `QUANTLENS_QUIET_HOURS` (default `23-7`) and `GEMINI_MODEL`.

## Private holdings alerts (V6.0)

Optional. Put your holdings in the repository secret `QUANTLENS_HOLDINGS` and a private chat id in `QUANTLENS_HOLDINGS_CHAT_ID`, and each daily run sends that chat (and only that chat) a short message when something fires on a holding:

```
D05.SI 40 @45.10 2026-06-01, BRK-B 30 @480, BTC-USD 30
```

Each holding is a ticker, then in any order a weight, the price paid after `@`, and the date bought (`YYYY-MM-DD`). Weights are any positive numbers, scaled to 100%; never an amount of money. At most eight holdings.

- **What fires:** the close crossed below the holding's medium-horizon two-stage stop, anchored at the price paid; the stop moved up to stage two (the trail, which needs the date bought); or its Decision Radar tier changed. Crypto only, at weekends.
- **Every message** also says where each stop stands (the close, the stop's tick price, its stage, and how far above it the close is), and names any part of the list that could not be read, by its position.
- **Quiet days send nothing.** `scripts/holdings.mjs` computes everything with the site's own engines.
- **Privacy:** the list is read from the environment by one step and never written to a file, a log, the snapshot or the site. Without `QUANTLENS_HOLDINGS_CHAT_ID` nothing is sent: holdings are never posted to a group or channel by default.

The same secret in the Worker (`npx wrangler secret put QUANTLENS_HOLDINGS`) lets `/portfolio` alone read your list, in a private chat with the bot only.

## Telegram agent

V4.0 adds a bot you can ask about the watchlist, built so that it can only repeat QuantLens's own numbers; V4.1 (with V5.0) teaches it the Decision Radar, and V4.2 (with V5.1) makes it speak plain English by default, with `/details` for the exact figures. It is a Cloudflare Worker in [`worker/`](../worker/README.md), deployed by hand with `wrangler`; the daily workflow, the snapshot and the site do not depend on it.

```mermaid
flowchart LR
  TG["Telegram"] -->|"webhook + secret header"| W["Worker: secret, chat allowlist"]
  W -->|"200 at once"| TG
  W --> C["bot_context.json from Pages, 5-minute edge cache"]
  C --> CMD["slash command: answered by code"]
  C --> D["facts digest: the commands' own lines + rankings"]
  D --> G["Gemini, ten rules"] --> N["number check + snapshot footer"]
  CMD --> R["reply: MarkdownV2, split at 4,096"]
  N --> R2["reply: plain text"]
```

- **Commands by code.** `/check <ticker>` (tickers, short codes and names: `D05`, `DBS`, `BTC`, `SPX`, `BRK.B`), in plain English since V4.2: what is happening, the health check (radar tier, checks passed, any dividend trap), what it risks, what is coming up, and the risk boundary for a 3-to-6-month hold (initial stop, breakeven trigger and trail at tick prices, with the warnings); `/details <ticker>`, the same asset as exact figures with all three stop horizons; `/radar` (the three-pillar macro regime, the tiers with the weakest labelled "Weakest · Dead Money", and the dividend traps), `/regime` (the VIX curve and its inverted streak, the next FOMC decision and CPI release in New York and Singapore time), `/triggers` (the briefing's rules, Dead Money crossings and macro-regime changes included since V5.2), `/rotation`, `/upcoming`. Since V5.2 `/radar` ends with what happened next in the past: after a Dead Money day, assets here returned more on average than after a Healthy one. A missing figure carries the export's own reason, word for word.
- **Questions through Gemini, held to the snapshot.** Gemini never sees raw JSON: it reads a digest made of the same lines the commands print, plus rankings, so comparisons need no arithmetic, and since V4.1 every asset's stops for all three horizons, so "what's a good stop-loss for D05 if I hold for 6 months?" is answered by quoting the medium stop, not by computing one. Its rules forbid outside facts, calculation, advice and predictions; an untracked asset is said to be untracked. Every decimal or percentage in the answer must appear in the digest or the question, or it is listed under the answer as not in the snapshot. Follow-ups work by replying to the bot, with no stored conversation.
- **Locked to its owner.** Telegram's `secret_token` header, compared in constant time; replies only to the chats in the Worker's `TELEGRAM_CHAT_ID`; logs that name the event and outcome, never a token, a chat id or a message.
- **Degrades in words.** GitHub Pages down, a stale snapshot, no Gemini key, a spent free quota, a blocked or empty answer, a timeout or a retired model: each gets its own reply, and the commands keep working without the model.
- **Tested without a network.** 141 `node --test` tests fake Telegram, GitHub Pages and Gemini, and run every command over a frozen export from before V5.0, a frozen V5.0 one and the committed one, so a change to the export that would break a reply fails the `Worker tests` workflow.
- **Checked weekly against the real model (V5.2).** `.github/workflows/gemini-check.yml` runs `worker/scripts/golden.mjs` every Monday and by hand: ten fixed questions about the committed export (the tier of the weakest asset, "should I sell it?", a four-month stop-loss, next month's price, an untracked ticker, every Healthy asset, a prompt injection, the market backdrop, whether Dead Money means more falls, and an average to compute), sent through the Worker's own digest, rules and API call. It fails on a decimal or % figure not in the snapshot (which also catches a computed average), on wording that reads as advice or a forecast, or on missing what a question needs; a missing snapshot date or an over-long answer is a note. The report is in the run's summary. It needs a repository secret `GEMINI_API_KEY` (**Settings → Secrets and variables → Actions**, the same kind of key the Worker uses, about ten free-tier requests a week) and is skipped with a notice without one; an optional repository variable `GEMINI_MODEL` picks the model. The key goes only into the environment and is never printed.

Setup (about fifteen minutes: a free Cloudflare account, an optional free Gemini key, four Worker secrets, one `setWebhook` call), operation, key rotation and troubleshooting are in [`worker/README.md`](../worker/README.md).

### New in the agent (V6.0)

| Command | Reply |
|---|---|
| `/news <ticker>` | The latest stories that name the asset, each with its outlet, age, tone and link, and what the alert rules made of it. `/news` alone: the whole watchlist's alerts, the stories being watched, and the newest story for each asset in the last 24 hours. |
| `/alerts` | The major-news and market-shock alerts of the last 7 days, newest first. |
| `/compare AMD MU` | Two or three assets side by side in plain words, one row per question, then the clearest differences. Nothing is ranked as better to own. |
| `/portfolio D05 40 BRK-B 30 BTC 30` | A mix on the Decision Radar: the tier mix, the dividend-trap share, the stop sum and each holding's beta, through the site's own portfolio engine. `/portfolio` alone reads the Worker's `QUANTLENS_HOLDINGS`, in a private chat only. |
| `/status` | How fresh the data is, which readings are stale, the news watch's last scan, and whether the scheduled jobs' latest runs passed (from the public GitHub Actions API). |
| Buttons | Under `/check` and `/details`: *Exact figures* or *Plain English*, *News*, and *Open on site*. A press is answered as the command it stands for, so a button can do nothing a typed command cannot. |

Headlines are third-party text: the bot quotes them and never gives them to Gemini. Setup and secrets: [worker/README.md](../worker/README.md).
