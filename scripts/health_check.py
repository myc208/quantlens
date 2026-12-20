#!/usr/bin/env python3
"""QuantLens health check (V6.0): is everything still running? If not, one issue says what is wrong.

Run daily by .github/workflows/health.yml, a few hours after the market-data refresh. It checks:

  snapshot      data/market_snapshot.json was written in the last 30 hours, and no more than a
                quarter of the watchlist is carried over from older snapshots
  jobs          the latest run of each scheduled workflow succeeded and is recent enough for its
                schedule (GitHub switches schedules off after 60 days without a commit, silently)
  news file     news.json on the `live` branch is at most 8 hours old
  alert log     data/alerts.json is a valid alert log
  calendar      scripts/macro_calendar.json covers at least the next 60 days (FOMC, CPI, holidays)

With problems, it opens an issue titled "QuantLens health: ..." or, if one is open, rewrites its
body and comments only when the list of problems changed. With none, it closes the open issue with
a comment. It reads only this repository and never prints the token.

    python scripts/health_check.py               # needs GITHUB_REPOSITORY and GITHUB_TOKEN
    python scripts/health_check.py --dry-run     # prints the report, touches no issue
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parent.parent
SNAPSHOT = ROOT / "data" / "market_snapshot.json"
ALERTS = ROOT / "data" / "alerts.json"
CALENDAR = ROOT / "scripts" / "macro_calendar.json"
API = "https://api.github.com"
USER_AGENT = "quantlens-health"
TITLE = "QuantLens health"
KEYS_MARK = re.compile(r"<!-- health-keys: ([^>]*) -->")

SNAPSHOT_MAX_HOURS = 30
STALE_MAX_SHARE = 0.25
NEWS_MAX_HOURS = 8
CALENDAR_MIN_DAYS = 60
# (workflow file, its name in words, the longest normal gap between runs in hours)
WORKFLOWS = (
    ("update-market-data.yml", "the daily market-data refresh", 30),
    ("news-watch.yml", "the hourly news watch", 8),
    ("gemini-check.yml", "the weekly Gemini answer check", 8 * 24),
    ("sync-macro-calendar.yml", "the monthly macro-calendar sync", 33 * 24),
)


def parse_time(value: Any) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo else moment.replace(tzinfo=timezone.utc)


def hours_since(moment: datetime, now: datetime) -> float:
    return (now - moment).total_seconds() / 3600


class GitHub:
    """The few REST calls the check needs. Errors name the call and the status, never the token."""

    def __init__(self, repo: str, token: str, opener: Callable[..., Any] | None = None) -> None:
        self.repo, self.token, self.opener = repo, token, opener or urllib.request.urlopen

    def request(self, method: str, path: str, body: dict[str, Any] | None = None, raw: bool = False) -> Any:
        url = path if path.startswith("https://") else f"{API}/repos/{self.repo}{path}"
        headers = {"Authorization": f"Bearer {self.token}", "User-Agent": USER_AGENT, "X-GitHub-Api-Version": "2022-11-28",
                   "Accept": "application/vnd.github.raw+json" if raw else "application/vnd.github+json"}
        data = json.dumps(body).encode("utf-8") if body is not None else None
        if data is not None:
            headers["Content-Type"] = "application/json"
        request = urllib.request.Request(url, data=data, method=method, headers=headers)
        try:
            with self.opener(request, timeout=20) as response:
                payload = response.read(5_000_000)
        except urllib.error.HTTPError as exc:
            raise RuntimeError(f"GitHub {method} {path.split('?')[0]}: HTTP {exc.code}") from None
        except Exception as exc:  # noqa: BLE001
            raise RuntimeError(f"GitHub {method} {path.split('?')[0]}: {type(exc).__name__}") from None
        return json.loads(payload) if payload else None


# --------------------------------------------------------------------------- #
# Checks: each returns (problems, notes); a problem is (key, words)
# --------------------------------------------------------------------------- #

def check_snapshot(snapshot: Any, now: datetime) -> tuple[list[tuple[str, str]], list[str]]:
    if not isinstance(snapshot, dict) or not isinstance(snapshot.get("assets"), list):
        return [("snapshot-unreadable", "data/market_snapshot.json could not be read as a snapshot.")], []
    problems, notes = [], []
    written = parse_time(snapshot.get("generatedAt"))
    if written is None:
        problems.append(("snapshot-unreadable", "data/market_snapshot.json has no valid generatedAt time."))
    else:
        age = hours_since(written, now)
        if age > SNAPSHOT_MAX_HOURS:
            problems.append(("snapshot-old", f"The snapshot is {age:.0f} hours old (written {snapshot['generatedAt']}): "
                                             "the daily refresh has not written a new one."))
        else:
            notes.append(f"Snapshot written {age:.0f} hours ago.")
    stale = [asset.get("ticker") for asset in snapshot["assets"] if isinstance(asset, dict) and asset.get("status") == "stale"]
    total = len(snapshot["assets"])
    if total and len(stale) / total > STALE_MAX_SHARE:
        problems.append(("stale-assets", f"{len(stale)} of {total} assets are carried over from older snapshots: {', '.join(map(str, stale))}."))
    elif stale:
        notes.append(f"Carried over this time: {', '.join(map(str, stale))}.")
    return problems, notes


def check_workflows(github: GitHub, now: datetime) -> tuple[list[tuple[str, str]], list[str]]:
    problems, notes = [], []
    for file, words, max_hours in WORKFLOWS:
        try:
            runs = github.request("GET", f"/actions/workflows/{file}/runs?per_page=1&branch=main&exclude_pull_requests=true")
        except RuntimeError as exc:
            problems.append((f"job-unreadable-{file}", f"Could not read the runs of {words} ({exc})."))
            continue
        latest = (runs or {}).get("workflow_runs") or []
        if not latest:
            notes.append(f"{words[0].upper()}{words[1:]} has not run yet.")
            continue
        run = latest[0]
        started = parse_time(run.get("created_at"))
        link = run.get("html_url") or ""
        if run.get("status") == "completed" and run.get("conclusion") not in {"success", "skipped", "neutral"}:
            problems.append((f"job-failed-{file}", f"The latest run of {words} ended in {run.get('conclusion')}: {link}"))
        elif started is not None and hours_since(started, now) > max_hours:
            problems.append((f"job-quiet-{file}", f"{words[0].upper()}{words[1:]} last ran {hours_since(started, now) / 24:.1f} days ago "
                                                  f"(expected at least every {max_hours} hours). GitHub turns schedules off after 60 days "
                                                  "without a commit: re-enable it in the Actions tab."))
        else:
            notes.append(f"{words[0].upper()}{words[1:]}: {run.get('conclusion') or run.get('status')}.")
    return problems, notes


def check_news(github: GitHub, now: datetime) -> tuple[list[tuple[str, str]], list[str]]:
    try:
        doc = github.request("GET", "/contents/news.json?ref=live", raw=True)
    except RuntimeError as exc:
        return [("news-missing", f"news.json could not be read from the live branch ({exc}).")], []
    scanned = parse_time(doc.get("asOf")) if isinstance(doc, dict) else None
    if scanned is None:
        return [("news-invalid", "news.json on the live branch has no valid asOf time.")], []
    age = hours_since(scanned, now)
    if age > NEWS_MAX_HOURS:
        return [("news-old", f"news.json was last written {age:.0f} hours ago: the hourly news watch has stopped publishing.")], []
    return [], [f"News file written {age:.1f} hours ago."]


def check_alert_log(log: Any) -> tuple[list[tuple[str, str]], list[str]]:
    if not isinstance(log, dict) or log.get("schema") != "quantlens.alerts/1" or not isinstance(log.get("alerts"), list):
        return [("alerts-invalid", "data/alerts.json is not a valid alert log (schema quantlens.alerts/1).")], []
    return [], [f"Alert log: {len(log['alerts'])} alert(s) kept."]


def check_calendar(calendar: Any, today: date) -> tuple[list[tuple[str, str]], list[str]]:
    coverage = calendar.get("coverage") if isinstance(calendar, dict) else None
    try:
        until = date.fromisoformat(coverage["to"])
    except (TypeError, KeyError, ValueError):
        return [("calendar-invalid", "scripts/macro_calendar.json has no valid coverage.to date.")], []
    left = (until - today).days
    if left < CALENDAR_MIN_DAYS:
        return [("calendar-ending", f"The macro calendar covers dates only to {until.isoformat()} ({left} days left): merge the "
                                    "monthly sync's pull request, or add next year's FOMC, CPI and holiday dates by hand.")], []
    return [], [f"Macro calendar covers to {until.isoformat()}."]


def load(path: Path) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def run_checks(github: GitHub | None, now: datetime, root: Path = ROOT) -> tuple[list[tuple[str, str]], list[str]]:
    problems: list[tuple[str, str]] = []
    notes: list[str] = []
    results = [check_snapshot(load(root / "data" / "market_snapshot.json"), now),
               check_alert_log(load(root / "data" / "alerts.json")),
               check_calendar(load(root / "scripts" / "macro_calendar.json"), now.date())]
    if github is not None:
        results += [check_workflows(github, now), check_news(github, now)]
    for found, said in results:
        problems += found
        notes += said
    return problems, notes


# --------------------------------------------------------------------------- #
# The issue
# --------------------------------------------------------------------------- #

def report_body(problems: list[tuple[str, str]], notes: list[str], now: datetime) -> str:
    lines = [f"Checked {now.strftime('%Y-%m-%d %H:%M')} UTC by `scripts/health_check.py` (`.github/workflows/health.yml`).", ""]
    if problems:
        lines += ["**What needs attention**", ""] + [f"- {words}" for _, words in problems] + [""]
    if notes:
        lines += ["**Everything else**", ""] + [f"- {note}" for note in notes] + [""]
    lines += ["This issue is updated by the daily check and closed by it once every check passes. MAINTENANCE.md says what to do for each problem.",
              f"<!-- health-keys: {','.join(sorted(key for key, _ in problems))} -->"]
    return "\n".join(lines)


def find_open_issue(github: GitHub) -> dict[str, Any] | None:
    issues = github.request("GET", "/issues?state=open&per_page=100") or []
    for issue in issues:
        if isinstance(issue, dict) and "pull_request" not in issue and str(issue.get("title", "")).startswith(TITLE):
            return issue
    return None


def sync_issue(github: GitHub, problems: list[tuple[str, str]], notes: list[str], now: datetime) -> str:
    """Open, update or close the health issue. Returns what it did: opened, updated, commented, closed or nothing."""
    issue = find_open_issue(github)
    keys = ",".join(sorted(key for key, _ in problems))
    if problems:
        title = f"{TITLE}: {len(problems)} problem{'s' if len(problems) != 1 else ''}"
        body = report_body(problems, notes, now)
        if issue is None:
            github.request("POST", "/issues", {"title": title, "body": body})
            return "opened"
        old = KEYS_MARK.search(issue.get("body") or "")
        github.request("PATCH", f"/issues/{issue['number']}", {"title": title, "body": body})
        if old is not None and old.group(1) == keys:
            return "updated"
        github.request("POST", f"/issues/{issue['number']}/comments",
                       {"body": "The problems changed:\n\n" + "\n".join(f"- {words}" for _, words in problems)})
        return "commented"
    if issue is None:
        return "nothing"
    github.request("POST", f"/issues/{issue['number']}/comments", {"body": f"Every check passes again ({now.strftime('%Y-%m-%d %H:%M')} UTC). Closing."})
    github.request("PATCH", f"/issues/{issue['number']}", {"state": "closed", "state_reason": "completed"})
    return "closed"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--dry-run", action="store_true", help="print the report and touch no issue")
    settings = parser.parse_args(argv)
    now = datetime.now(timezone.utc)
    repo = (os.environ.get("GITHUB_REPOSITORY") or "").strip()
    token = (os.environ.get("GITHUB_TOKEN") or "").strip()
    github = GitHub(repo, token) if repo and token else None
    problems, notes = run_checks(github, now)
    print(report_body(problems, notes, now))
    if github is None:
        print("\n(GITHUB_REPOSITORY and GITHUB_TOKEN are not set: the jobs and the news file were not checked, and no issue was touched.)")
        return 0
    if settings.dry_run:
        return 0
    try:
        print(f"\nIssue: {sync_issue(github, problems, notes, now)}")
    except RuntimeError as exc:
        print(f"\nThe health issue could not be updated: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
