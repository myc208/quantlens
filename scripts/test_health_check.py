#!/usr/bin/env python3
"""Unit tests for V6.0's daily health check (Gate 1).

    python -m unittest discover -s scripts -p "test_*.py"

Each check is fed a hand-made input; the issue is opened, updated without noise, commented on
only when the problems change, and closed once every check passes. GitHub is faked; the token
never appears in an error.
"""

from __future__ import annotations

import io
import json
import sys
import unittest
import urllib.error
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import health_check as hc  # noqa: E402 - path set up above

NOW = datetime(2026, 12, 20, 3, 15, tzinfo=timezone.utc)
TOKEN = "ghs_fake_token_value_123"


def stamp(hours_ago: float) -> str:
    return (NOW - timedelta(hours=hours_ago)).strftime("%Y-%m-%dT%H:%M:%SZ")


class FakeGitHub(hc.GitHub):
    """Answers from a dict of (method, path prefix) -> payload or exception, and records each call."""

    def __init__(self, routes: dict[tuple[str, str], object]):
        super().__init__("example/quantlens", TOKEN)
        self.routes, self.calls = routes, []

    def request(self, method, path, body=None, raw=False):
        self.calls.append((method, path.split("?")[0], body))
        for (verb, prefix), answer in self.routes.items():
            if verb == method and path.startswith(prefix):
                if isinstance(answer, Exception):
                    raise answer
                return answer
        return None


def runs(conclusion="success", hours_ago=2.0, status="completed"):
    return {"workflow_runs": [{"status": status, "conclusion": conclusion, "created_at": stamp(hours_ago), "html_url": "https://github.com/x/runs/1"}]}


class Checks(unittest.TestCase):
    def test_snapshot_age_and_carried_over_assets(self):
        assets = [{"ticker": f"T{i}", "status": "stale" if i < 2 else "fresh"} for i in range(10)]
        self.assertEqual(hc.check_snapshot({"generatedAt": stamp(5), "assets": assets}, NOW),
                         ([], ["Snapshot written 5 hours ago.", "Carried over this time: T0, T1."]))
        problems, _ = hc.check_snapshot({"generatedAt": stamp(50), "assets": assets}, NOW)
        self.assertEqual([key for key, _ in problems], ["snapshot-old"])
        self.assertIn("50 hours old", problems[0][1])
        many = [{"ticker": f"T{i}", "status": "stale" if i < 3 else "fresh"} for i in range(10)]
        self.assertEqual([key for key, _ in hc.check_snapshot({"generatedAt": stamp(1), "assets": many}, NOW)[0]], ["stale-assets"])
        self.assertEqual(hc.check_snapshot(None, NOW)[0][0][0], "snapshot-unreadable")

    def test_jobs_failed_quiet_running_or_never_run(self):
        github = FakeGitHub({
            ("GET", "/actions/workflows/update-market-data.yml"): runs("failure"),
            ("GET", "/actions/workflows/news-watch.yml"): runs(hours_ago=20),
            ("GET", "/actions/workflows/gemini-check.yml"): runs(None, 0.1, "in_progress"),
            ("GET", "/actions/workflows/sync-macro-calendar.yml"): {"workflow_runs": []},
        })
        problems, notes = hc.check_workflows(github, NOW)
        self.assertEqual([key for key, _ in problems], ["job-failed-update-market-data.yml", "job-quiet-news-watch.yml"])
        self.assertIn("ended in failure: https://github.com/x/runs/1", problems[0][1])
        self.assertIn("last ran 0.8 days ago (expected at least every 8 hours)", problems[1][1])
        self.assertEqual(notes, ["The weekly Gemini answer check: in_progress.", "The monthly macro-calendar sync has not run yet."])

    def test_news_file_alert_log_and_calendar(self):
        fresh = FakeGitHub({("GET", "/contents/news.json"): {"asOf": stamp(1.5)}})
        self.assertEqual(hc.check_news(fresh, NOW), ([], ["News file written 1.5 hours ago."]))
        old = FakeGitHub({("GET", "/contents/news.json"): {"asOf": stamp(12)}})
        self.assertEqual(hc.check_news(old, NOW)[0][0][0], "news-old")
        gone = FakeGitHub({("GET", "/contents/news.json"): RuntimeError("GitHub GET /contents/news.json: HTTP 404")})
        self.assertIn("HTTP 404", hc.check_news(gone, NOW)[0][0][1])
        self.assertEqual(hc.check_alert_log({"schema": "quantlens.alerts/1", "alerts": []}), ([], ["Alert log: 0 alert(s) kept."]))
        self.assertEqual(hc.check_alert_log({"schema": "other"})[0][0][0], "alerts-invalid")
        self.assertEqual(hc.check_calendar({"coverage": {"to": "2027-12-31"}}, date(2026, 12, 20))[0], [])
        ending = hc.check_calendar({"coverage": {"to": "2027-01-31"}}, date(2026, 12, 20))[0]
        self.assertEqual(ending[0][0], "calendar-ending")
        self.assertIn("(42 days left)", ending[0][1])

    def test_the_committed_files_pass_the_local_checks(self):
        problems, notes = hc.run_checks(None, datetime.now(timezone.utc))
        self.assertEqual([key for key, _ in problems if key != "snapshot-old"], [])
        self.assertTrue(any(note.startswith("Macro calendar covers to") for note in notes))


class Issue(unittest.TestCase):
    PROBLEMS = [("news-old", "news.json was last written 12 hours ago."), ("snapshot-old", "The snapshot is 50 hours old.")]

    def test_problems_open_one_issue(self):
        github = FakeGitHub({("GET", "/issues"): []})
        self.assertEqual(hc.sync_issue(github, self.PROBLEMS, ["note"], NOW), "opened")
        method, path, body = github.calls[-1]
        self.assertEqual((method, path, body["title"]), ("POST", "/issues", "QuantLens health: 2 problems"))
        self.assertIn("- news.json was last written 12 hours ago.", body["body"])
        self.assertIn("<!-- health-keys: news-old,snapshot-old -->", body["body"])

    def test_the_same_problems_update_quietly_and_new_ones_comment(self):
        open_issue = {"number": 7, "title": "QuantLens health: 2 problems", "body": "x <!-- health-keys: news-old,snapshot-old -->"}
        github = FakeGitHub({("GET", "/issues"): [{"number": 3, "title": "Unrelated"}, {"number": 9, "title": "QuantLens health: PR", "pull_request": {}}, open_issue]})
        self.assertEqual(hc.sync_issue(github, self.PROBLEMS, [], NOW), "updated")
        self.assertEqual([call[:2] for call in github.calls[1:]], [("PATCH", "/issues/7")])
        github.calls.clear()
        self.assertEqual(hc.sync_issue(github, self.PROBLEMS[:1], [], NOW), "commented")
        self.assertEqual([call[:2] for call in github.calls[1:]], [("PATCH", "/issues/7"), ("POST", "/issues/7/comments")])
        self.assertEqual(github.calls[1][2]["title"], "QuantLens health: 1 problem")

    def test_a_clean_run_closes_the_issue_or_does_nothing(self):
        github = FakeGitHub({("GET", "/issues"): [{"number": 7, "title": "QuantLens health: 1 problem", "body": ""}]})
        self.assertEqual(hc.sync_issue(github, [], ["ok"], NOW), "closed")
        self.assertEqual(github.calls[-1], ("PATCH", "/issues/7", {"state": "closed", "state_reason": "completed"}))
        self.assertEqual(hc.sync_issue(FakeGitHub({("GET", "/issues"): []}), [], [], NOW), "nothing")


class Client(unittest.TestCase):
    def test_requests_carry_the_token_in_a_header_and_errors_never_show_it(self):
        seen = []

        class Response(io.BytesIO):
            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

        def opener(request, timeout=None):
            seen.append(request)
            return Response(json.dumps({"ok": True}).encode())

        github = hc.GitHub("example/quantlens", TOKEN, opener)
        self.assertEqual(github.request("POST", "/issues", {"title": "t"}), {"ok": True})
        self.assertEqual(seen[0].full_url, "https://api.github.com/repos/example/quantlens/issues")
        self.assertEqual(seen[0].get_header("Authorization"), f"Bearer {TOKEN}")
        self.assertNotIn(TOKEN, seen[0].full_url)

        def failing(request, timeout=None):
            raise urllib.error.HTTPError(request.full_url, 403, "Forbidden", None, None)

        with self.assertRaises(RuntimeError) as raised:
            hc.GitHub("example/quantlens", TOKEN, failing).request("GET", "/issues?state=open")
        self.assertEqual(str(raised.exception), "GitHub GET /issues: HTTP 403")
        self.assertNotIn(TOKEN, str(raised.exception))


if __name__ == "__main__":
    unittest.main()
