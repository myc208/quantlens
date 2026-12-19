#!/usr/bin/env python3
"""Unit tests for V6.0's private holdings alerts and the Sunday week in review (Gate 1).

    python -m unittest discover -s scripts -p "test_*.py"

The holdings list stays private: it reaches scripts/holdings.mjs through a minimal environment
without the Telegram token, the message goes to private chats only, and no log line names a
holding. What fires (a close through the stop, the stop moving up, a tier change) fires once per
session. The week in review appears only in the Sunday-in-Singapore edition. The Node scripts
are run for real against the committed snapshot where Node.js is installed.
"""

from __future__ import annotations

import json
import shutil
import sys
import unittest
import unittest.mock
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_fundamentals as ff  # noqa: E402 - path set up above

TOKEN = "123456789:TEST-fake_token-value"
SECRET_LIST = "D05.SI 40 @45.10 2026-06-01, BRK-B 30 @480, BTC-USD 30 @90000 2026-10-01, A17U.SI 10, GME 5"
FRIDAY_RUN = datetime(2026, 12, 18, 22, 30, tzinfo=timezone.utc)   # Saturday 06:30 in Singapore
SATURDAY_RUN = datetime(2026, 12, 19, 22, 30, tzinfo=timezone.utc)  # Sunday 06:30 in Singapore
SUNDAY_RUN = datetime(2026, 12, 20, 22, 30, tzinfo=timezone.utc)    # Monday 06:30 in Singapore


def holding(ticker, *, market="SG", quote="2026-12-18", stop=None, tier="Neutral", before="Neutral", score=2, trap=False, entry=45.1):
    return {"ticker": ticker, "name": ticker, "currency": "SGD", "market": market, "quoteAsOf": quote, "weight": 25.0,
            "entry": entry, "since": "2026-06-01", "tier": tier, "tierBefore": before, "score": score, "trap": trap,
            "stop": stop, "stopNote": None if stop else "no price paid"}


def stop(**extra):
    base = {"stage": 1, "level": 39.41, "levelPrice": 39.41, "high": 47.0, "close": 40.0, "date": "2026-12-18", "breached": False,
            "crossed": False, "raised": False, "gap": 0.015, "dated": True, "distance": 0.126, "trail": 0.145, "breakeven": 0.158}
    base.update(extra)
    return base


def report(*holdings, errors=()):
    return {"generatedAt": "2026-12-18T22:40:00Z", "regime": "Calm", "multiplier": 1.0, "holdings": list(holdings), "errors": list(errors)}


class Recorder:
    """A fake urlopen for Telegram: records each body, answers ok."""

    class Response:
        def read(self, _limit=None):
            return b'{"ok": true}'

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

    def __init__(self):
        self.bodies = []

    def __call__(self, request, timeout=None):
        self.bodies.append(json.loads(request.data))
        return self.Response()


class Recipients(unittest.TestCase):
    def test_private_chats_only_unless_a_chat_is_named(self):
        self.assertEqual(ff.holdings_recipients({"TELEGRAM_CHAT_ID": "4815162342, -1009876543210, @QuantLensTest, 42"}), ["4815162342", "42"])
        self.assertEqual(ff.holdings_recipients({"TELEGRAM_CHAT_ID": "-100123", "QUANTLENS_HOLDINGS_CHAT_ID": "777"}), ["777"])
        self.assertEqual(ff.holdings_recipients({"TELEGRAM_CHAT_ID": "-100123, @channel"}), [])


class Events(unittest.TestCase):
    BEFORE = {"D05.SI": "2026-12-17", "BTC-USD": "2026-12-17", "U11.SI": "2026-12-17"}

    def test_a_crossing_a_raise_and_a_tier_change_fire_on_a_new_session(self):
        data = report(holding("D05.SI", stop=stop(crossed=True, breached=True)),
                      holding("U11.SI", stop=stop(raised=True, stage=2), tier="Dead Money", before="Neutral", score=1),
                      holding("C6L.SI", stop=stop(crossed=True), quote="2026-12-17"))  # an old session: nothing
        kinds = [(event["kind"], event["holding"]["ticker"]) for event in ff.holdings_events(data, {**self.BEFORE, "C6L.SI": "2026-12-17"}, FRIDAY_RUN)]
        self.assertEqual(kinds, [("stop", "D05.SI"), ("raised", "U11.SI"), ("tier", "U11.SI")])

    def test_still_below_is_not_news_and_weekends_count_only_crypto(self):
        quiet = report(holding("D05.SI", stop=stop(breached=True, crossed=False)))
        self.assertEqual(ff.holdings_events(quiet, self.BEFORE, FRIDAY_RUN), [])
        coin = holding("BTC-USD", market="CRYPTO", quote="2026-12-19", stop=stop(crossed=True, breached=True))
        stock = holding("D05.SI", quote="2026-12-19", stop=stop(crossed=True, breached=True))
        kinds = [event["holding"]["ticker"] for event in ff.holdings_events(report(coin, stock), self.BEFORE, SATURDAY_RUN)]
        self.assertEqual(kinds, ["BTC-USD"])

    def test_the_message_says_what_fired_and_where_every_stop_stands(self):
        crossed = holding("D05.SI", stop=stop(crossed=True, breached=True, stage=2, close=59.3, levelPrice=66.47, high=77.75, gap=-0.108))
        raised = holding("U11.SI", stop=stop(raised=True, stage=2, levelPrice=36.2, gap=0.04))
        undated = holding("C6L.SI", stop=stop(stage=1, dated=False, close=6.5, levelPrice=5.92, gap=0.098))
        bare = holding("A17U.SI", entry=None)
        data = report(crossed, raised, undated, bare, errors=["holding 5: GME is not on the watchlist"])
        events = ff.holdings_events(data, {}, FRIDAY_RUN)
        text = ff.holdings_message(data, events, FRIDAY_RUN, ff.BriefingFormat(False))
        lines = text.split("\n")
        self.assertEqual(lines[0], "🔒 Your holdings · Fri 18 Dec 2026")
        self.assertEqual(lines[1], "🔻 D05.SI closed at SGD 59.30, below your 3-to-6-month stop at 66.47 "
                                   "(it trails 14.5% below the highest close since you bought, 77.75).")
        self.assertEqual(lines[2], "⬆️ U11.SI reached its breakeven trigger, +15.8% above the 45.10 you paid: the stop now sits at your entry "
                                   "or higher and trails 14.5% below the highest close (36.20 today).")
        self.assertIn("• D05.SI 59.30 · stop 66.47, stage 2, below it", lines)
        self.assertIn("• C6L.SI 6.50 · stop 5.92, stage 1, 9.8% above it (add the date bought to trail it)", lines)
        self.assertIn("• A17U.SI: no price paid in the list · Neutral", lines)
        self.assertIn("⚠ Part of QUANTLENS_HOLDINGS could not be used: holding 5: GME is not on the watchlist", lines)
        self.assertTrue(lines[-1].startswith("Medium-horizon stops from today's volatility and the Calm regime (×1.00)"))
        first = holding("D05.SI", stop=stop(crossed=True, breached=True, stage=1, close=39.0, levelPrice=39.41))
        self.assertIn("(12.6% below the 45.10 you paid)", ff.holding_event_text({"kind": "stop", "holding": first}))
        markdown = ff.holdings_message(data, events, FRIDAY_RUN, ff.BriefingFormat(True))
        self.assertIn("SGD 59\\.30", markdown)


class Delivery(unittest.TestCase):
    ENV = {"TELEGRAM_BOT_TOKEN": TOKEN, "TELEGRAM_CHAT_ID": "4815162342, -1009876543210", "QUANTLENS_HOLDINGS": SECRET_LIST}

    def deliver(self, env, data, opener=None, now=FRIDAY_RUN, previous=None):
        class Done:
            returncode = 0
            stdout = json.dumps(data)

        seen = {}

        def runner(args, **kwargs):
            seen.update(args=args, env=kwargs["env"])
            return Done()

        with unittest.mock.patch.object(ff, "load_previous", lambda _path: previous):
            outcome = ff.deliver_holdings(Path("data/market_snapshot.json"), Path("previous.json"), env, opener=opener, now=now,
                                          runner=runner, pause=lambda _s: None)
        return outcome, seen

    def test_not_set_up_means_nothing_at_all(self):
        for env in ({}, {"TELEGRAM_BOT_TOKEN": TOKEN}, {"QUANTLENS_HOLDINGS": SECRET_LIST}):
            self.assertEqual(self.deliver(env, report())[0], "skipped")

    def test_no_private_chat_is_a_warning_not_a_group_message(self):
        with self.assertLogs(ff.LOG, level="WARNING") as logged:
            outcome, seen = self.deliver({**self.ENV, "TELEGRAM_CHAT_ID": "-1009876543210"}, report())
        self.assertEqual((outcome, seen), ("failed", {}))
        self.assertIn("QUANTLENS_HOLDINGS_CHAT_ID", logged.output[0])

    @unittest.skipUnless(shutil.which("node"), "Node.js is not installed")
    def test_sent_privately_once_and_logged_without_a_holding(self):
        data = report(holding("D05.SI", stop=stop(crossed=True, breached=True)))
        opener = Recorder()
        with self.assertLogs(ff.LOG, level="INFO") as logged:
            outcome, seen = self.deliver(self.ENV, data, opener)
        self.assertEqual(outcome, "sent")
        self.assertEqual([body["chat_id"] for body in opener.bodies], ["4815162342"], "the group never gets it")
        self.assertIn("D05\\.SI closed at", opener.bodies[0]["text"])
        self.assertNotIn("disable_notification", opener.bodies[0])
        self.assertEqual(set(seen["env"]) - {"SYSTEMROOT", "HOME", "USERPROFILE", "TEMP", "TMP"}, {"PATH", "QUANTLENS_HOLDINGS"},
                         "the script sees the list and nothing else secret")
        self.assertEqual(seen["env"]["QUANTLENS_HOLDINGS"], SECRET_LIST)
        self.assertFalse(any(SECRET_LIST in arg for arg in seen["args"]), "the list is never an argument")
        for line in logged.output:
            for word in ("D05", "BRK", "45.10", TOKEN, "4815162342"):
                self.assertNotIn(word, line)

    @unittest.skipUnless(shutil.which("node"), "Node.js is not installed")
    def test_quiet_days_send_nothing_and_errors_wait_for_sunday(self):
        opener = Recorder()
        quiet = report(holding("D05.SI", stop=stop()), errors=["holding 5: GME is not on the watchlist"])
        self.assertEqual(self.deliver(self.ENV, quiet, opener)[0], "quiet")
        self.assertEqual(self.deliver(self.ENV, quiet, opener, now=SATURDAY_RUN)[0], "sent")
        self.assertEqual(len(opener.bodies), 1)
        self.assertIn("GME is not on the watchlist", opener.bodies[0]["text"])

    @unittest.skipUnless(shutil.which("node"), "Node.js is not installed")
    def test_data_that_failed_a_check_is_not_used(self):
        env = {**self.ENV, "QUANTLENS_FETCH": "success", "QUANTLENS_VALIDATE": "failure"}
        self.assertEqual(self.deliver(env, report(holding("D05.SI", stop=stop(crossed=True))))[0], "held-back")


@unittest.skipUnless(shutil.which("node"), "Node.js is not installed")
class AgainstTheCommittedSnapshot(unittest.TestCase):
    """The JavaScript side for real: the contract between holdings.mjs, signals.mjs and Python."""

    def test_the_holdings_script_reads_the_list_and_sizes_each_stop(self):
        data = ff.run_holdings_check(ff.DEFAULT_OUTPUT, SECRET_LIST)
        self.assertIsNotNone(data)
        tickers = [entry["ticker"] for entry in data["holdings"]]
        self.assertEqual(tickers, ["D05.SI", "BRK-B", "BTC-USD", "A17U.SI"])
        self.assertEqual(data["errors"], ["holding 5: GME is not on the watchlist"])
        self.assertAlmostEqual(sum(entry["weight"] for entry in data["holdings"]), 100.0)
        brk = data["holdings"][1]
        self.assertEqual((brk["stop"]["stage"], brk["stop"]["dated"]), (1, False), "no date: stage one only")
        self.assertAlmostEqual(brk["stop"]["level"], 480 * (1 - brk["stop"]["distance"]))
        self.assertLessEqual(brk["stop"]["levelPrice"], brk["stop"]["level"], "rounded down to the tick")
        self.assertIsNone(data["holdings"][3]["stop"])
        self.assertEqual(data["holdings"][3]["stopNote"], "no price paid")
        self.assertIn(data["holdings"][0]["tier"], ff.BOT_CONTEXT_TIERS)

    def test_the_week_behind_matches_the_snapshot_closes(self):
        signals = ff.compute_signals(ff.DEFAULT_OUTPUT)
        snapshot = ff.load_json(ff.DEFAULT_OUTPUT)
        by_ticker = {asset["ticker"]: asset for asset in snapshot["assets"]}
        checked = 0
        for row in signals:
            week = row.get("week")
            if not week:
                continue
            asset = by_ticker[row["ticker"]]
            # The engines' long series: the stored history, then the last year of candles (close is field 4).
            closes = {day: close for day, close in asset.get("history") or []}
            closes.update({candle[0]: candle[4] for candle in asset.get("candles") or []})
            last_day = max(closes)
            if week["from"] not in closes:
                continue
            self.assertAlmostEqual(week["move"], closes[last_day] / closes[week["from"]] - 1, places=9, msg=row["ticker"])
            gap = (datetime.fromisoformat(last_day) - datetime.fromisoformat(week["from"])).days
            self.assertGreaterEqual(gap, 7, row["ticker"])
            checked += 1
        self.assertGreater(checked, 0)


class WeekInReview(unittest.TestCase):
    @staticmethod
    def row(ticker, move, *, tier="Neutral", tier_from="Neutral", trend="Pullback", trend_from="Pullback", tradable=True):
        return {"ticker": ticker, "tradable": tradable, "trend": trend, "tierHistory": [{"date": "2026-12-18", "tier": tier, "score": 2}],
                "week": {"from": "2026-12-11", "move": move, "tierFrom": tier_from, "trendFrom": trend_from}, "bucket": "global"}

    def test_only_the_sunday_edition_in_singapore_has_it(self):
        self.assertFalse(ff.is_review_run(FRIDAY_RUN))
        self.assertTrue(ff.is_review_run(SATURDAY_RUN))
        self.assertFalse(ff.is_review_run(SUNDAY_RUN))

    def test_movers_changes_and_alerts(self):
        rows = [self.row("MU", 0.211, tier="Neutral", tier_from="Dead Money", trend="Pullback", trend_from="Downtrend"),
                self.row("AMD", 0.245), self.row("ORCL", 0.24), self.row("WMT", 0.03), self.row("XOM", -0.068),
                self.row("D05.SI", -0.045, tier="Dead Money", tier_from="Neutral"), self.row("VOO", 0.019), self.row("^GSPC", -0.2, tradable=False)]
        alerts = [{"kind": "alert", "type": "shock", "id": "s", "ticker": "^GSPC", "name": "S&P 500", "severity": "critical", "move": -0.052, "vix": False}]
        lines = ff.week_review_lines(rows, alerts, ff.BriefingFormat(False))
        self.assertEqual(lines, [
            "", "📅 The week in review",
            "• Up most: AMD +24.5% · ORCL +24.0% · MU +21.1%",
            "• Down most: XOM −6.8% · D05.SI −4.5%",
            "• Health tier changes: MU Dead Money → Neutral · D05.SI Neutral → Dead Money",
            "• Trend regime changes: MU Downtrend → Pullback",
            "• Alerts this week: 🚨 S&P 500 −5.2% on the day (/alerts)",
            "Moves run from the last close at least a week earlier (seven days for crypto). A description of the week, not a forecast.",
        ])
        calm = ff.week_review_lines([self.row("BRK-B", 0.01)], None, ff.BriefingFormat(False))
        self.assertIn("• A quiet week: no watchlist asset moved 2% either way.", calm)
        self.assertIn("• Health tiers: no changes", calm)
        self.assertIn("• No major-news or market-shock alerts this week.", calm)
        many = [self.row(f"T{i}", 0.0, tier="Healthy", tier_from="Neutral") for i in range(8)]
        self.assertIn("+2 more", ff.week_review_lines(many, None, ff.BriefingFormat(False))[3])


if __name__ == "__main__":
    import unittest.mock  # noqa: F401 - used by Delivery
    unittest.main()
