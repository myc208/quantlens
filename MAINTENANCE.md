# Maintaining QuantLens

QuantLens is meant to run for years with little attention. This page is the runbook: what to set up once, what runs when, what to do when the daily health check opens an issue, and the few routine jobs. How everything works is in [docs/](docs/architecture.md); the front page is the [README](README.md).

**The short version.** Nothing needs doing until GitHub notifies you of an issue titled *QuantLens health: …* or a pull request from Dependabot or the calendar sync. Each is handled below.

---

## Setup

### Required

1. **Settings → Pages → Build and deployment → Source: GitHub Actions.**
2. **Settings → Actions → General → Workflow permissions:** leave *Read repository contents* as the default (each workflow asks for what it needs), and tick **Allow GitHub Actions to create and approve pull requests**, which the monthly calendar sync needs.
3. Run *Update market data and deploy* once from the Actions tab. From then on it refreshes, tests and deploys every day.

The site needs no secrets. Everything below is optional and turns on one feature each.

### Repository secrets (Settings → Secrets and variables → Actions → Secrets)

| Secret | Turns on | Used by | Without it |
|---|---|---|---|
| `TELEGRAM_BOT_TOKEN` | Telegram messages | daily briefing, news alerts | nothing is sent; alerts are still recorded on the site |
| `TELEGRAM_CHAT_ID` | who gets them: one chat id, or several separated by commas | daily briefing, news alerts | as above |
| `FRED_API_KEY` | the credit and rates pillars of the macro regime, US CPI dates in the calendar sync, and the S&P 500, Nasdaq and Dow backup closes | only the FRED steps of the daily run, and the calendar sync; never the step that runs third-party data code | the regime uses the VIX pillar alone; CPI dates keep their last values; no index backup |
| `GEMINI_API_KEY` | the news watch's second check (it may only stop an alert), and the weekly Gemini answer check | news watch, `gemini-check.yml` | the alert rules decide alone; the weekly check is skipped |
| `QUANTLENS_HOLDINGS` | private alerts about your own holdings (format in [docs/telegram.md](docs/telegram.md#private-holdings-alerts-v60)) | the daily run's notify step only | no holdings message |
| `QUANTLENS_HOLDINGS_CHAT_ID` | the one private chat that gets the holdings message | as above | nothing is sent, even with holdings set |
| `CLOUDFLARE_API_TOKEN` | automatic deploys of the Telegram agent (template *Edit Cloudflare Workers*) | `worker-deploy.yml` | the job leaves a notice; deploy by hand |
| `CLOUDFLARE_ACCOUNT_ID` | needed only if the token can see more than one Cloudflare account | `worker-deploy.yml` | Wrangler picks the token's only account |

### Repository variables (same page → Variables)

| Variable | Default | What it changes |
|---|---|---|
| `QUANTLENS_ALERT_TZ` | `Asia/Singapore` | the time zone of the quiet hours |
| `QUANTLENS_QUIET_HOURS` | `23-7` | the hours during which a *major* alert arrives silently (a *critical* one always sounds) |
| `GEMINI_MODEL` | the agent's model in `worker/wrangler.toml` | the model the news watch and the weekly check use |

### The Telegram agent

The agent is a Cloudflare Worker with its own secrets, kept in Cloudflare, not in GitHub: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_CHAT_ID` (who may use it), and optionally `GEMINI_API_KEY` and `QUANTLENS_HOLDINGS` (for `/portfolio` alone, in a private chat). First-time setup, the webhook and troubleshooting: [worker/README.md](worker/README.md).

### After merging a new version

- **The Worker.** With `CLOUDFLARE_API_TOKEN` set, `worker-deploy.yml` deploys it as soon as the merge reaches `main`; check that run in the Actions tab. Without the token, deploy by hand from `worker/` (Node.js 22):

  ```bash
  npx wrangler deploy
  ```

- **New Worker secrets.** A deploy never changes the Worker's secrets. If a release adds one (V6.0 added the optional `QUANTLENS_HOLDINGS`), set it once:

  ```bash
  npx wrangler secret put QUANTLENS_HOLDINGS
  ```

- **New workflows** run on their schedules by themselves. To see one work at once, run it from the Actions tab (*Run workflow*). V6.0's news watch creates the `live` branch on its first run; leave that branch alone, because every run replaces it with one fresh commit.
- **The bot's buttons (once, for V6.0).** A webhook set before V6.0 passes messages only, so the new buttons under `/check` and `/details` would do nothing. Set the webhook again with `callback_query` added to `allowed_updates` ([worker/README.md, step 5](worker/README.md#5-point-telegram-at-the-worker)).
- **The bot's command menu** is refreshed by calling `setMyCommands` once ([worker/README.md, step 6](worker/README.md#6-optional-the-command-menu)), so the new commands appear when you type `/`.

---

## What runs when

All times UTC; Singapore is UTC+8.

| Workflow | Schedule | If it fails |
|---|---|---|
| Update market data and deploy (`update-market-data.yml`) | daily 22:30 (06:30 SGT), and every push and pull request | nothing is committed, the site keeps yesterday's data, and the briefing reports which step failed |
| News watch (`news-watch.yml`) | hourly at :17, 00:17-21:17 Mon-Fri; 01:17, 07:17, 13:17, 19:17 Sat-Sun | no alerts for that hour; the next run reads the same 72 hours of news |
| Health check (`health.yml`) | daily 03:15 | opens or updates the health issue |
| Worker tests (`worker.yml`) | changes to `worker/`, the engines or the export | a red check on the commit or pull request |
| Deploy the Telegram agent (`worker-deploy.yml`) | the Worker's code reaching `main` | the old Worker keeps running |
| Gemini answer check (`gemini-check.yml`) | Mondays 07:23 | the job fails; nothing else is affected. Without `GEMINI_API_KEY` it is skipped with a notice |
| Sync macro calendar (`sync-macro-calendar.yml`) | the 1st of each month, 06:00 | the calendar keeps its current dates |
| Dependabot | Mondays (actions), monthly (Python packages) | a pull request with a red check: see [Dependabot pull requests](#dependabot-pull-requests) |

GitHub runs schedules on a best-effort basis: a run can start late or, rarely, be skipped. A skipped daily refresh can always be run by hand.

---

## When the health check opens an issue

Once a day the health check compares what should have happened with what did. With a problem it opens **one** issue, *QuantLens health: N problems*, and keeps it up to date: it comments only when the list of problems changes, and closes the issue itself once every check passes. So you only ever need to fix the cause; you never need to close the issue.

Each problem has a key, shown at the bottom of the issue body.

| Key | Meaning | What to do |
|---|---|---|
| `snapshot-old` | the snapshot is more than 30 hours old: the daily refresh has not committed | open the latest *Update market data and deploy* run. A failed gate means the new data broke a rule: read the failing test, and if a provider changed its data, fix the parser and run the workflow again. If it simply did not run, run it by hand |
| `snapshot-unreadable` | `data/market_snapshot.json` cannot be read | revert the last data commit (`git revert`), then run the workflow |
| `stale-assets` | more than a quarter of the watchlist is carried over from older snapshots | usually Yahoo refusing requests for a day; wait one run. If it persists, read the run's log for the HTTP status, and update `yfinance` (`pip install -U yfinance` locally, test, commit the new lower bound if needed). A delisted ticker stays stale: remove it with `add_ticker.py --remove` |
| `job-failed-<workflow>` | the latest run of that workflow failed | open the run linked in the issue and read the failing step. A one-off network error clears on the next run; a repeated one needs a fix |
| `job-quiet-<workflow>` | that workflow has not run as often as its schedule says | **GitHub turns a schedule off after 60 days without a commit to the repository.** The daily data commit normally prevents that, but if the refresh stopped committing, every schedule can be switched off. Actions tab → the workflow → *Enable workflow*, then *Run workflow* |
| `job-unreadable-<workflow>` | the GitHub API did not answer for that workflow | usually passes by itself the next day |
| `news-old` | `news.json` on the `live` branch is more than 8 hours old | the news watch has stopped publishing: see its latest run. If the `live` branch was deleted, the next run recreates it |
| `news-missing`, `news-invalid` | `news.json` could not be read, or has no time | as `news-old`. Do not commit to the `live` branch by hand |
| `alerts-invalid` | `data/alerts.json` is not a valid alert log | revert the commit that changed it. The news watch only rewrites it when an alert fires |
| `calendar-ending` | the macro calendar covers fewer than 60 days ahead | merge the calendar sync's open pull request. If there is none, run *Sync macro calendar* by hand; if a source has not published next year's dates yet (the Fed usually does by the summer), the pull request says so |
| `calendar-invalid` | `scripts/macro_calendar.json` has no valid coverage | revert the last change to it |

To see the report locally without touching the issue (with `GITHUB_REPOSITORY` and a `GITHUB_TOKEN` set it also checks the workflows and the news file; without them it checks the committed files only):

```bash
python scripts/health_check.py --dry-run
```

---

## Routine upkeep

### Dependabot pull requests

Each Monday at most one grouped pull request updates the workflows' actions, and once a month one updates the pinned Python packages. Both test gates run on each. **Green: merge it. Red:** read the failing test. An action's major version can change its inputs; a package update can change a stored number, which is exactly why those packages are pinned, so if a test fails on a changed value, close the pull request and keep the pin. `yfinance` is not watched: update it only when Yahoo changes something and the stale-assets problem says so.

### The macro calendar

The monthly sync proposes a pull request whenever an FOMC, CPI or closure date changed. Read the dates it lists (they come from the Fed, BLS through FRED, NYSE and Singapore's Ministry of Manpower), and merge it. It never merges by itself, because a wrong date would misfire a trigger for a month. Around the end of each year, check that next year's dates are in: the health check warns 60 days before the coverage ends.

### Changing the watchlist

Use `scripts/add_ticker.py`; it changes the three files that name a ticker, together, and checks the ticker first. Full usage in [docs/data-pipeline.md](docs/data-pipeline.md#changing-the-watchlist).

```bash
python scripts/add_ticker.py NVDA --group tech
```

The command above shows the change as a diff. Add `--write` to make it, then run both gates, commit and push; the next refresh fetches the new asset.

### Rotating a secret

- **Telegram bot token:** in @BotFather, `/revoke`, then put the new token in the repository secret `TELEGRAM_BOT_TOKEN` and in the Worker (`npx wrangler secret put TELEGRAM_BOT_TOKEN`), and set the webhook again ([worker/README.md](worker/README.md)).
- **Gemini, FRED, Cloudflare:** make a new key at the provider, replace the secret, delete the old key.
- **Holdings:** edit `QUANTLENS_HOLDINGS` (repository and, if used, Worker). It is read fresh on every run.

### Running the gates locally

```bash
python -m unittest discover -s scripts -p "test_*.py"
```

```bash
python scripts/run_browser_tests.py --min-tests 100
```

From `worker/`:

```bash
node --test "test/*.test.mjs"
```

---

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| No daily briefing, but the site updated | `TELEGRAM_*` secrets missing or the bot was removed from the chat | check the secrets; send the bot a message from that chat. The run's log names a failed chat by its position in the list ("recipient 2 of 3"), never by its id |
| The briefing says a step failed | a gate stopped the commit | as `snapshot-old` above |
| A news alert you expected never came | the evidence was not strong enough, the asset had an alert in the last 72 hours, or Gemini dismissed it | the News tab shows what the rules made of each story ("watching", "stopped by the second check"); `/news TICKER` in the bot too |
| An alert arrived silently at night | it was *major*, not *critical*, inside the quiet hours | change `QUANTLENS_QUIET_HOURS` if you want different hours |
| The bot does not answer | webhook not set, or the Worker was not deployed | see [worker/README.md](worker/README.md) troubleshooting; `/status` works once it answers again |
| The site shows an asset as stale with a "Price guard" note | a close beyond the asset's limit was held back for one session | nothing: the next session confirms it or the bad print is gone |
| A stock's price looks a day old while the others moved | Yahoo failed for it and stocks have no free backup | nothing, if it is one day. Several days: see `stale-assets` |
| The phone app shows old data | it is offline and showing the last snapshot it loaded | reconnect; the age label says how old the data is |

---

> QuantLens describes the past and is not financial advice. Maintenance never changes that: no fix should add a BUY or SELL, a return forecast, or a figure the site cannot trace to its inputs.
