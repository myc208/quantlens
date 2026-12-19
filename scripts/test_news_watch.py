#!/usr/bin/env python3
"""Unit tests for V6.0's hourly news watch (Gate 1, standard library only).

    python -m unittest discover -s scripts -p "test_*.py"

The title rules (event types, crash words, and the filters that stop questions, speculation,
listicles, look-backs and law-firm adverts), the aliases, the evidence each type needs, the
severity, the 72-hour cooldown and its grave escalation, the market shocks, a whole scan and
alert cycle with faked feeds, quotes, Gemini and Telegram, the alert log and news.json
contracts, the secrets kept out of every message, and the daily briefing's new trigger kinds.
No test touches the network.
"""

from __future__ import annotations

import io
import json
import math
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_fundamentals as ff  # noqa: E402 - path set up above
import news_watch as nw  # noqa: E402

NOW = datetime(2026, 12, 18, 15, 17, tzinfo=timezone.utc)  # Friday, 23:17 in Singapore: inside the quiet hours
TOKEN = "123456789:TEST-fake_token-value"
CHATS = "4815162342,-1009876543210"

WATCHLIST = {"assets": [
    {"ticker": "AMD", "name": "Advanced Micro Devices, Inc.", "assetClass": "equity", "market": "US"},
    {"ticker": "D05.SI", "name": "DBS Group Holdings Ltd", "assetClass": "equity", "market": "SG"},
    {"ticker": "VOO", "name": "Vanguard S&P 500 ETF", "assetClass": "etf", "market": "US"},
    {"ticker": "^GSPC", "name": "S&P 500", "assetClass": "index", "market": "US"},
]}
CONFIG = {
    "schemaVersion": 1,
    "aliases": {"AMD": ["AMD", "Advanced Micro Devices"], "D05.SI": ["DBS"]},
    "related": [{"ticker": "NVDA", "name": "Nvidia", "aliases": ["Nvidia", "NVDA"], "moves": ["AMD", "^GSPC"]}],
    "shocks": [{"ticker": "^GSPC", "label": "S&P 500", "major": 0.03, "critical": 0.05},
               {"ticker": "^VIX", "label": "VIX", "vix": True, "level": 30, "jump": 0.2, "criticalLevel": 45}],
}


def headline(title: str, hours_ago: float, host: str = "www.reuters.com", summary: str | None = None) -> dict:
    return {"title": title, "link": f"https://{host}/{abs(hash(title)) % 10_000}", "published": NOW - timedelta(hours=hours_ago),
            "summary": summary}


def move(change: float, session: str = "2026-12-18", price: float = 100.0) -> dict:
    return {"session": session, "move": change, "price": price * (1 + change), "previousClose": price}


FEEDS = {
    "AMD": [headline("SEC charges AMD with accounting fraud", 2.3),
            headline("SEC charges AMD with accounting fraud", 2.0, "finance.yahoo.com"),  # a syndicated copy
            headline("AMD shares plunge after SEC fraud charges", 1.3, "www.bloomberg.com"),
            headline("Is AMD a buy after the selloff?", 0.8)],
    "D05.SI": None,  # the feed fails
    "VOO": [headline("S&P 500 tumbles as tech sells off", 1.0)],
    "^GSPC": [],
    "NVDA": [headline("Nvidia hit with US export ban on China chips", 3.3),
             headline("Nvidia tumbles as US bans chip exports", 2.8, "www.cnbc.com")],
}
MOVES = {"AMD": move(-0.12), "NVDA": move(-0.07), "^GSPC": move(-0.035, price=6000), "^VIX": {"session": "2026-12-18", "move": 0.25, "price": 33.0, "previousClose": 26.4}}
SIGMAS = {"AMD": 0.03}


def fake_headlines(ticker: str) -> list[dict]:
    feed = FEEDS.get(ticker, [])
    if feed is None:
        raise OSError("feed unreachable")
    return feed


def run_scan(log=None, feeds=None, moves=None, now=NOW):
    subjects = nw.build_subjects(WATCHLIST, CONFIG)
    return nw.scan(subjects, CONFIG, log or [], SIGMAS, now,
                   headlines_of=feeds or fake_headlines, move_of=lambda symbol: (moves or MOVES).get(symbol))


class Recorder:
    """A fake sender: records (texts, silent) and answers 'sent'."""

    def __init__(self, outcome="sent"):
        self.calls = []
        self.outcome = outcome

    def __call__(self, texts, silent):
        self.calls.append((texts, silent))
        return self.outcome


def no_review(_alerts, _env):
    return None, {}


class TitleRules(unittest.TestCase):
    def types(self, title):
        return nw.classify(title)["types"]

    def test_each_event_type_is_recognised(self):
        cases = {
            "SEC charges Super Micro with accounting fraud": "fraud",
            "Founder indicted on wire fraud counts": "fraud",
            "Retailer files for Chapter 11 bankruptcy protection": "insolvency",
            "Developer defaults on dollar bonds": "insolvency",
            "Exchange halts trading in the shares": "halt",
            "Nasdaq to delist the company": "halt",
            "AMD cuts full-year guidance as data center demand slows": "guidance",
            "Maker issues profit warning": "guidance",
            "DBS suspends its dividend": "dividend",
            "REIT slashes distribution by 30%": "dividend",
            "EU opens probe into Microsoft cloud deals": "probe",
            "Police raid the company's offices": "probe",
            "US export curbs hit chipmakers": "sanctions",
            "Company added to entity list": "sanctions",
            "Boeing CEO steps down": "leadership",
            "Chairman arrested in Tokyo": "leadership",
            "Tesla recalls 2 million vehicles": "safety",
            "FDA rejects the obesity drug": "safety",
            "Singapore Airlines flight hit by severe turbulence, one dead": "safety",
            "Avalanche bridge exploited for $100 million": "breach",
            "Hindenburg discloses a short position": "short",
        }
        for title, expected in cases.items():
            self.assertIn(expected, self.types(title), title)

    def test_crash_words_are_separate_from_the_event_types(self):
        verdict = nw.classify("Nvidia stock plunges after Jensen Huang comments on quantum computing")
        self.assertEqual(verdict["types"], [])
        self.assertTrue(verdict["crash"])
        for title in ("Bitcoin's worst day since 2022", "Shares crater on the news", "A bloodbath in chip stocks"):
            self.assertTrue(nw.classify(title)["crash"], title)
        self.assertFalse(nw.classify("Micron misses estimates")["crash"])

    def test_questions_speculation_listicles_lookbacks_and_adverts_void_the_title(self):
        for title, reason in (
            ("Is AMD about to crash?", "a question or speculation"),
            ("AMD could face an export ban", "a question or speculation"),
            ("If a stock market crash hits in 2027, do this", "a question or speculation"),
            ("3 stocks to avoid after the fraud scandal", "a question or speculation"),
            ("ROSEN, A TOP RANKED LAW FIRM, encourages investors in AMD to secure counsel: securities fraud class action", "an advert"),
            ("Shareholders who lost money on AMD should contact the firm", "an advert"),
            ("Five years ago, the bankruptcy that shook the market", "a look back"),
        ):
            verdict = nw.classify(title)
            self.assertEqual((verdict["types"], verdict["crash"], verdict["excluded"]), ([], False, reason), title)

    def test_a_hedged_title_reports_no_event_but_keeps_its_crash(self):
        verdict = nw.classify("Nvidia sinks on fears of a wider export ban")
        self.assertEqual(verdict["types"], [])
        self.assertTrue(verdict["crash"])
        self.assertTrue(verdict["tentative"])
        self.assertEqual(self.types("Company plans to cut its dividend"), [])
        self.assertEqual(self.types("Lender reportedly weighing bankruptcy filing"), [])

    def test_analyst_cuts_are_not_company_guidance(self):
        self.assertEqual(self.types("Morgan Stanley analyst cuts Tesla delivery forecast"), [])
        self.assertEqual(self.types("Broker lowers DBS dividend estimates"), [])
        self.assertIn("guidance", self.types("Tesla cuts its delivery forecast"))

    def test_vader_is_no_evidence(self):
        """The reason tone is shown but never used: these real crash headlines barely register."""
        analyzer = ff.SentimentIntensityAnalyzer()
        self.assertGreater(ff.score_title(analyzer, "Exxon files for bankruptcy")["compound"], -0.05)
        self.assertGreater(ff.score_title(analyzer, "Nvidia shares tumble 17% as DeepSeek rattles AI trade")["compound"], 0)


class Aliases(unittest.TestCase):
    def test_capitals_only_aliases_and_whole_words(self):
        pattern = nw.alias_pattern(["CAT", "Caterpillar"])
        self.assertTrue(pattern.search("CAT shares slide"))
        self.assertTrue(pattern.search("caterpillar recalls loaders"))
        self.assertFalse(pattern.search("The cat that ate the market"))
        self.assertFalse(pattern.search("CATL wins a contract"))
        ether = nw.alias_pattern(["Ether", "ETH"])
        self.assertFalse(ether.search("Ethernet switch maker"))
        self.assertTrue(ether.search("$ETH drops 9%"))
        self.assertTrue(nw.alias_pattern(["BRK"]).search("BRK-B slips"))
        self.assertIsNone(nw.alias_pattern([" ", ""]))

    def test_default_aliases_and_outlets(self):
        self.assertEqual(nw.default_aliases({"ticker": "D05.SI", "name": "DBS Group Holdings Ltd"}), ["D05", "DBS"])
        self.assertEqual(nw.default_aliases({"ticker": "BRK-B", "name": "Berkshire Hathaway Inc. (Class B)"}), ["BRK", "Berkshire Hathaway"])
        self.assertEqual(nw.outlet("https://www.reuters.com/x"), "Reuters")
        self.assertEqual(nw.outlet("https://uk.finance.yahoo.com/news/x"), "Yahoo Finance")
        self.assertEqual(nw.outlet("https://unknown.example/x"), "unknown.example")
        self.assertIsNone(nw.outlet(None))

    def test_the_committed_settings_match_the_watchlist(self):
        watchlist = ff.load_json(ff.DEFAULT_WATCHLIST)
        config = ff.load_json(nw.CONFIG_PATH)
        self.assertEqual(nw.validate_watch_config(config, {entry["ticker"] for entry in watchlist["assets"]}), [])
        bad = json.loads(json.dumps(config))
        bad["related"][0]["moves"].append("GME")
        bad["shocks"][0]["major"] = 0.2
        errors = nw.validate_watch_config(bad, {entry["ticker"] for entry in watchlist["assets"]})
        self.assertTrue(any("GME" in message for message in errors))
        self.assertTrue(any("0 < major < critical" in message for message in errors))


class Evidence(unittest.TestCase):
    SUBJECT = {"ticker": "AMD", "assetClass": "equity", "related": False}
    PUBLISHED = NOW - timedelta(hours=2)

    def candidate(self, type_id, headlines):
        return {"ticker": "AMD", "type": type_id, "headlines": headlines, "story": {}}

    def test_the_market_check_uses_sigma_or_the_size_rule(self):
        by_sigma = nw.market_check(self.SUBJECT, move(-0.08), 0.03, self.PUBLISHED)
        self.assertAlmostEqual(by_sigma["z"], math.log(0.92) / 0.03)
        self.assertEqual((by_sigma["rule"], by_sigma["agrees"]), ("sigma", True))
        by_size = nw.market_check(self.SUBJECT, move(-0.10), None, self.PUBLISHED)
        self.assertEqual((by_size["rule"], by_size["agrees"], by_size["z"]), ("size", True, None))
        small = nw.market_check(self.SUBJECT, move(-0.04), 0.03, self.PUBLISHED)
        self.assertFalse(small["agrees"])
        self.assertFalse(nw.market_check(self.SUBJECT, move(0.15), 0.03, self.PUBLISHED)["agrees"], "a rise never backs bad news")
        related = nw.market_check({"ticker": "NVDA", "assetClass": "equity", "related": True}, move(-0.05), None, self.PUBLISHED)
        self.assertEqual((related["rule"], related["threshold"]), ("size", 0.05))

    def test_only_a_session_after_the_story_counts(self):
        self.assertIsNone(nw.market_check(self.SUBJECT, move(-0.2, session="2026-12-17"), 0.03, self.PUBLISHED))
        self.assertIsNone(nw.market_check(self.SUBJECT, move(-0.2, session="2026-12-22"), 0.03, self.PUBLISHED))
        self.assertIsNotNone(nw.market_check(self.SUBJECT, move(-0.2, session="2026-12-21"), 0.03, self.PUBLISHED))
        self.assertIsNone(nw.market_check(self.SUBJECT, None, 0.03, self.PUBLISHED))

    def test_what_each_type_needs(self):
        agrees = nw.market_check(self.SUBJECT, move(-0.11), 0.03, self.PUBLISHED)
        weak = nw.market_check(self.SUBJECT, move(-0.01), 0.03, self.PUBLISHED)
        judge = nw.judge
        # Grave: the market OR a second headline.
        self.assertEqual(judge(self.candidate("fraud", 1), None)["alert"], False)
        self.assertEqual(judge(self.candidate("fraud", 2), None), {"alert": True, "severity": "major", "waitingFor": None})
        self.assertEqual(judge(self.candidate("fraud", 1), agrees)["severity"], "critical")
        # Other types: the market OR three headlines.
        self.assertFalse(judge(self.candidate("guidance", 2), weak)["alert"])
        self.assertEqual(judge(self.candidate("guidance", 3), weak)["severity"], "major")
        self.assertEqual(judge(self.candidate("guidance", 1), agrees)["severity"], "major")
        # A crash word alone: the market AND a second headline.
        self.assertFalse(judge(self.candidate("crash", 5), weak)["alert"])
        self.assertFalse(judge(self.candidate("crash", 1), agrees)["alert"])
        self.assertTrue(judge(self.candidate("crash", 2), agrees)["alert"])
        self.assertEqual(judge(self.candidate("crash", 1), weak)["waitingFor"], "the market to agree and a second headline")

    def test_a_fall_twice_its_trigger_is_critical_for_any_type(self):
        huge = nw.market_check(self.SUBJECT, move(-0.20), None, self.PUBLISHED)  # twice the 10% rule
        self.assertAlmostEqual(huge["factor"], 2.0)
        self.assertEqual(nw.judge(self.candidate("guidance", 1), huge)["severity"], "critical")
        self.assertEqual(nw.judge(self.candidate("crash", 2), huge)["severity"], "critical")

    def test_cooldown_and_grave_escalation(self):
        log = [{"kind": "news", "ticker": "AMD", "type": "guidance", "at": ff.iso_timestamp(NOW - timedelta(hours=10)), "delivery": "sent"}]
        self.assertEqual(nw.cooled(log, "AMD", "guidance", NOW), "earlier")
        self.assertEqual(nw.cooled(log, "AMD", "probe", NOW), "cooldown")
        self.assertIsNone(nw.cooled(log, "AMD", "insolvency", NOW), "a grave type after a lesser one is sent")
        self.assertIsNone(nw.cooled(log, "MU", "guidance", NOW))
        self.assertIsNone(nw.cooled(log, "AMD", "guidance", NOW + timedelta(hours=63)), "72 hours later it can fire again")
        grave = [{"kind": "news", "ticker": "AMD", "type": "fraud", "at": ff.iso_timestamp(NOW), "delivery": "sent"}]
        self.assertEqual(nw.cooled(grave, "AMD", "insolvency", NOW), "cooldown")
        dismissed = [{"kind": "news", "ticker": "AMD", "type": "probe", "at": ff.iso_timestamp(NOW), "delivery": "dismissed"}]
        self.assertEqual(nw.cooled(dismissed, "AMD", "probe", NOW), "earlier", "a dismissed story is not asked about again")
        self.assertIsNone(nw.cooled(dismissed, "AMD", "guidance", NOW))

    def test_market_shocks(self):
        index = CONFIG["shocks"][0]
        vix = CONFIG["shocks"][1]
        self.assertIsNone(nw.shock_alert(index, move(-0.029), NOW))
        self.assertEqual(nw.shock_alert(index, move(-0.03), NOW)["severity"], "major")
        self.assertEqual(nw.shock_alert(index, move(-0.05), NOW)["id"], "shock:^GSPC:critical:2026-12-18")
        self.assertIsNone(nw.shock_alert(index, move(0.06), NOW))
        self.assertIsNone(nw.shock_alert(vix, {"session": "2026-12-18", "move": 0.5, "price": 25.0, "previousClose": 16.7}, NOW))
        self.assertIsNone(nw.shock_alert(vix, {"session": "2026-12-18", "move": 0.1, "price": 32.0, "previousClose": 29.1}, NOW))
        self.assertEqual(nw.shock_alert(vix, {"session": "2026-12-18", "move": 0.2, "price": 31.0, "previousClose": 25.8}, NOW)["severity"], "major")
        self.assertEqual(nw.shock_alert(vix, {"session": "2026-12-18", "move": 0.0, "price": 46.0, "previousClose": 46.0}, NOW)["severity"], "critical")
        major = nw.shock_alert(index, move(-0.03), NOW)
        critical = nw.shock_alert(index, move(-0.06), NOW)
        self.assertTrue(nw.shock_known([dict(critical)], major), "a major one never follows a critical one")
        self.assertFalse(nw.shock_known([dict(major)], critical), "a critical one may follow a major one")
        self.assertFalse(nw.shock_known([dict(major)], {**major, "session": "2026-12-19"}))


class ScanAndAlert(unittest.TestCase):
    def test_a_scan_finds_the_alerts_and_keeps_watching_the_rest(self):
        document = run_scan()
        self.assertEqual(document["schema"], nw.SCAN_SCHEMA)
        self.assertEqual(document["feeds"], {"read": 4, "failed": ["D05.SI"]})
        self.assertEqual([(a["kind"], a["ticker"], a["severity"]) for a in document["alerts"]],
                         [("news", "AMD", "critical"), ("shock", "^GSPC", "major"), ("shock", "^VIX", "major"), ("news", "NVDA", "major")])
        amd = document["alerts"][0]
        self.assertEqual((amd["type"], amd["headlines"], amd["title"]), ("fraud", 2, "SEC charges AMD with accounting fraud"))
        self.assertEqual(amd["market"]["rule"], "both")
        self.assertEqual(amd["moves"], [])
        nvda = document["alerts"][3]
        self.assertTrue(nvda["related"])
        self.assertEqual(nvda["moves"], [{"ticker": "AMD", "move": -0.12}, {"ticker": "^GSPC", "move": -0.035}])
        # AMD's lone crash headline is watched, not sent: one alert per asset per run.
        self.assertIn({"ticker": "AMD", "type": "crash", "title": "AMD shares plunge after SEC fraud charges", "status": "watching",
                       "headlines": 1, "waitingFor": "the market to agree and a second headline"}, document["flags"])
        # The ETF's feed is read for /news but never judged: index and ETF moves are the shocks' job.
        self.assertFalse(any(flag["ticker"] == "VOO" for flag in document["flags"]))
        dbs = next(item for item in document["news"] if item["ticker"] == "D05.SI")
        self.assertEqual((dbs["status"], dbs["stories"]), ("unavailable", []))
        stories = next(item for item in document["news"] if item["ticker"] == "AMD")["stories"]
        self.assertEqual(next(s for s in stories if s["title"].startswith("SEC"))["copies"], 2, "syndicated copies are merged")

    def test_the_alert_stage_sends_logs_and_never_sends_twice(self):
        scan_doc = run_scan()
        sender = Recorder()

        def reviewer(alerts, env):
            self.assertEqual({a["ticker"] for a in alerts if a["kind"] == "news"}, {"AMD", "NVDA"})
            self.assertTrue(all("summary" in a for a in alerts if a["kind"] == "news"), "the second check sees the summary")
            return "gemini-test", {next(a["id"] for a in alerts if a["ticker"] == "NVDA"): {"verdict": "dismissed", "why": "an opinion piece"},
                                   alerts[0]["id"]: {"verdict": "confirmed", "why": "reports SEC charges"}}

        log, news_doc, recorded = nw.run_alerts(scan_doc, nw.empty_log(), {}, NOW, sender, reviewer)
        self.assertEqual(nw.validate_log(log), [])
        self.assertEqual(nw.validate_news_doc(news_doc), [])
        self.assertEqual(news_doc["feeds"], {"read": 4, "failed": ["D05.SI"]}, "for the bot's /status")
        self.assertEqual([(a["ticker"], a["delivery"], a["quiet"]) for a in recorded],
                         [("AMD", "sent", False), ("^GSPC", "sent", True), ("^VIX", "sent", True), ("NVDA", "dismissed", True)])
        self.assertEqual([silent for _texts, silent in sender.calls], [False, True, True], "a critical alert always sounds")
        self.assertTrue(all("summary" not in alert for alert in log["alerts"]), "the summary is never stored")
        self.assertEqual(log["updated"], ff.iso_timestamp(NOW))
        self.assertIn("Second check (Gemini): the headline reports the event.", sender.calls[0][0][False])
        amd_news = next(a for a in news_doc["assets"] if a["ticker"] == "AMD")
        self.assertTrue(all(story["named"] for story in amd_news["stories"]), "stories naming the asset come first")
        flags = {story["title"]: story["flag"] for story in amd_news["stories"]}
        self.assertEqual(flags["SEC charges AMD with accounting fraud"]["status"], "alert")
        self.assertEqual(flags["AMD shares plunge after SEC fraud charges"]["status"], "watching")
        self.assertIsNone(flags["Is AMD a buy after the selloff?"])
        nvda_news = next(a for a in news_doc["assets"] if a["ticker"] == "NVDA")
        self.assertEqual({s["flag"]["status"] for s in nvda_news["stories"] if s["flag"]}, {"dismissed", "watching"})

        again = Recorder()
        log2, _news, recorded2 = nw.run_alerts(scan_doc, log, {}, NOW + timedelta(minutes=5), again, reviewer)
        self.assertEqual((recorded2, again.calls), ([], []))
        self.assertEqual(log2["alerts"], log["alerts"])
        # The next hour's scan sees the log: nothing is sent again for these stories or this session.
        later = run_scan(log=log["alerts"], now=NOW + timedelta(hours=1))
        self.assertEqual(later["alerts"], [])
        self.assertEqual({(f["ticker"], f["status"]) for f in later["flags"]}, {("AMD", "earlier"), ("AMD", "cooldown"), ("NVDA", "earlier"), ("NVDA", "watching")})

    def test_without_telegram_the_alerts_are_recorded_and_without_a_key_nothing_is_reviewed(self):
        log, _news, recorded = nw.run_alerts(run_scan(), nw.empty_log(), {}, NOW, None, nw.review)
        self.assertEqual({a["delivery"] for a in recorded}, {"not-configured"})
        self.assertTrue(all(a.get("review") is None for a in recorded if a["kind"] == "news"))
        self.assertEqual(nw.validate_log(log), [])

    def test_more_than_five_alerts_end_in_one_closing_message(self):
        feeds = {}
        watchlist = {"assets": [{"ticker": f"T{i}", "name": f"Company{i} Inc.", "assetClass": "equity", "market": "US"} for i in range(7)]}
        for i in range(7):
            feeds[f"T{i}"] = [headline(f"Company{i} files for bankruptcy", 2), headline(f"Company{i} bankruptcy filing shocks investors", 1)]
        config = {**CONFIG, "aliases": {}, "related": [], "shocks": CONFIG["shocks"][:1]}
        document = nw.scan(nw.build_subjects(watchlist, config), config, [], {}, NOW, headlines_of=lambda t: feeds.get(t, []),
                           move_of=lambda _s: None)
        self.assertEqual(len(document["alerts"]), 7)
        sender = Recorder()
        _log, _news, recorded = nw.run_alerts(document, nw.empty_log(), {}, NOW, sender, no_review)
        self.assertEqual(len(sender.calls), 6)
        self.assertIn("…and 2 more alerts in this check (T5, T6): /alerts lists them.", sender.calls[-1][0][False])
        self.assertEqual({a["delivery"] for a in recorded}, {"sent"})

    def test_the_log_keeps_a_year_and_refuses_a_broken_file(self):
        old = {"id": "shock:^GSPC:major:2025-11-01", "kind": "shock", "at": "2025-11-01T15:17:00Z", "severity": "major", "ticker": "^GSPC",
               "name": "S&P 500", "move": -0.031, "price": 1, "previousClose": 1, "session": "2025-11-01", "delivery": "sent"}
        self.assertEqual(nw.prune([old], NOW), [])
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "alerts.json"
            self.assertEqual(nw.load_log(path)["alerts"], [])
            path.write_text('{"schema": "quantlens.alerts/1", "alerts": [{"id": 1}]}', encoding="utf-8")
            with self.assertRaises(ValueError):
                nw.load_log(path)
        self.assertEqual(nw.validate_log(ff.load_json(ff.ALERTS_PATH)), [], "the committed log is valid")


class Messages(unittest.TestCase):
    def alerts(self):
        log, _news, recorded = nw.run_alerts(run_scan(), nw.empty_log(), {}, NOW, None, no_review)
        return {alert["ticker"]: alert for alert in recorded}

    def test_a_news_alert_says_what_why_and_where_to_read(self):
        amd = self.alerts()["AMD"]
        text = nw.alert_message(amd, ff.BriefingFormat(False), NOW, "Asia/Singapore")
        lines = text.split("\n")
        self.assertEqual(lines[0], "🚨 Critical news · AMD (Advanced Micro Devices, Inc.)")
        self.assertEqual(lines[1], "Fraud or charges: SEC charges AMD with accounting fraud")
        self.assertEqual(lines[2], "Reuters · 2 h ago (Fri 20:59 SGT)")
        self.assertEqual(lines[3], "Why it was flagged: names the company · reports fraud or criminal charges · 2 separately written headlines in 72 h "
                                   "· AMD −12.0% today (−4.3σ)")
        self.assertTrue(lines[4].startswith("Read the story: https://www.reuters.com/"))
        self.assertEqual(lines[-1], "Flagged by fixed rules from headlines and prices: not a forecast, not advice.")

    def test_a_related_alert_shows_the_watchlist_names_beside_it(self):
        nvda = self.alerts()["NVDA"]
        text = nw.alert_message(nvda, ff.BriefingFormat(False), NOW, "Asia/Singapore")
        self.assertIn("⚠️ Major news · NVDA (Nvidia, not on your watchlist)", text)
        self.assertIn("Watchlist names it usually moves with (a hand-kept list), today: AMD −12.0% · ^GSPC −3.5%", text)
        self.assertIn("NVDA −7.0% today (past the 5% rule)", text)

    def test_shock_messages(self):
        alerts = self.alerts()
        index = nw.alert_message(alerts["^GSPC"], ff.BriefingFormat(False), NOW, "Asia/Singapore").split("\n")
        self.assertEqual(index[0], "⚠️ Market shock · S&P 500 −3.5% today")
        self.assertEqual(index[1], "6,000.00 at the last close → 5,790.00 now (session of Fri 18 Dec).")
        vix = nw.alert_message(alerts["^VIX"], ff.BriefingFormat(False), NOW, "Asia/Singapore")
        self.assertIn("The VIX is at 33.0, against 26.4 at the last close", vix)

    def test_markdown_escapes_the_headline(self):
        alert = {**self.alerts()["AMD"], "title": "AMD (Q4) -5%! [update]_now"}
        text = nw.alert_message(alert, ff.BriefingFormat(True), NOW, "Asia/Singapore")
        self.assertIn("_AMD \\(Q4\\) \\-5%\\! \\[update\\]\\_now_", text)

    def test_quiet_hours(self):
        self.assertTrue(nw.quiet_now(NOW, "Asia/Singapore", "23-7"))
        self.assertFalse(nw.quiet_now(NOW, "America/New_York", "23-7"))
        self.assertTrue(nw.quiet_now(NOW, "America/New_York", "9-17"))
        self.assertFalse(nw.quiet_now(NOW, "Asia/Singapore", "off"))
        self.assertFalse(nw.quiet_now(NOW, "Asia/Singapore", "5-5"))
        self.assertTrue(nw.quiet_now(NOW, "Not/AZone", "23-7"), "an unknown zone falls back to Singapore")


class Delivery(unittest.TestCase):
    class Response:
        def __init__(self, payload):
            self.payload = payload

        def read(self, _limit=None):
            return json.dumps(self.payload).encode()

        def __enter__(self):
            return self

        def __exit__(self, *_):
            return False

    def test_every_chat_gets_it_silently_when_asked_and_no_secret_is_logged(self):
        bodies = []

        def opener(request, timeout=None):
            body = json.loads(request.data)
            bodies.append(body)
            if body["chat_id"] == "4815162342":  # this chat always fails, with the secrets in the error
                raise OSError(f"connection reset while talking to bot{TOKEN} for chat 4815162342")
            return self.Response({"ok": True})

        send = nw.telegram_sender({"TELEGRAM_BOT_TOKEN": TOKEN, "TELEGRAM_CHAT_ID": CHATS}, opener=opener, pause=lambda _s: None)
        with self.assertLogs(ff.LOG, level="WARNING") as logged:
            outcome = send({True: "*x*", False: "x"}, True)
        self.assertEqual(outcome, "partial")
        self.assertTrue(all(body.get("disable_notification") is True for body in bodies))
        for line in logged.output:
            self.assertNotIn(TOKEN, line)
            self.assertNotIn("4815162342", line)
            self.assertIn("recipient", line)
        self.assertIsNone(nw.telegram_sender({"TELEGRAM_BOT_TOKEN": TOKEN}))
        self.assertIsNone(nw.telegram_sender({"TELEGRAM_CHAT_ID": CHATS}))

    def test_the_review_runs_only_with_a_key_and_reads_only_clear_verdicts(self):
        alerts = [{"id": "news:AMD:fraud:x", "kind": "news", "name": "AMD", "ticker": "AMD", "type": "fraud", "title": "t", "summary": None}]
        self.assertEqual(nw.review(alerts, {}), (None, {}))
        seen = {}

        class Done:
            returncode = 0
            stdout = json.dumps({"model": "gemini-test", "verdicts": {"news:AMD:fraud:x": {"verdict": "dismissed", "why": "  an   advert "},
                                                                      "other": {"verdict": "maybe"}}})

        def runner(args, **kwargs):
            seen.update(args=args, env=kwargs["env"], input=kwargs["input"])
            return Done()

        model, verdicts = nw.review(alerts, {"GEMINI_API_KEY": "test-key-123", "GEMINI_MODEL": "m"}, runner=runner)
        if model is None:  # Node.js is not installed here: the review is skipped, which is the documented fallback
            self.skipTest("Node.js is not installed")
        self.assertEqual((model, verdicts), ("gemini-test", {"news:AMD:fraud:x": {"verdict": "dismissed", "why": "an advert"}}))
        self.assertEqual(seen["env"]["GEMINI_API_KEY"], "test-key-123")
        self.assertFalse(any("test-key-123" in str(arg) for arg in seen["args"]), "the key is never an argument")
        self.assertNotIn("TELEGRAM_BOT_TOKEN", seen["env"], "the review sees no other secret")

        class Broken:
            returncode = 0
            stdout = "not json"

        with self.assertLogs(ff.LOG, level="WARNING"):
            self.assertEqual(nw.review(alerts, {"GEMINI_API_KEY": "k"}, runner=lambda *_a, **_k: Broken()), (None, {}))


class BriefingTriggers(unittest.TestCase):
    """V6.0's two trigger kinds in the daily briefing: the watch's alerts, and earnings reactions."""

    @staticmethod
    def row(ticker, **extra):
        base = {"ticker": ticker, "name": ticker, "trend": "Pullback", "technical": 50.0, "fundamental": None, "assetClass": "equity",
                "market": "US", "bucket": "global", "tradable": True, "quoteAsOf": "2026-12-18", "nextEarnings": None, "nextExDividend": None,
                "typicalMove": None, "worstMove": None, "dailyReturn": 0.001, "zScore": 0.1, "relativeStrength3m": None, "benchmark": None,
                "trendHistory": [], "tierHistory": [], "lastReaction": None}
        base.update(extra)
        return base

    def test_recent_alerts_are_the_delivered_ones_of_the_last_24_hours(self):
        log = nw.empty_log()
        log["alerts"] = [
            {"id": "a", "kind": "news", "at": "2026-12-18T09:00:00Z", "severity": "major", "ticker": "AMD", "name": "AMD", "type": "guidance",
             "label": "Guidance cut", "title": "AMD cuts guidance", "link": None, "headlines": 3, "delivery": "sent"},
            {"id": "b", "kind": "shock", "at": "2026-12-17T20:00:00Z", "severity": "critical", "ticker": "^GSPC", "name": "S&P 500",
             "move": -0.052, "price": 1, "previousClose": 1, "session": "2026-12-17", "delivery": "sent-plain"},
            {"id": "c", "kind": "news", "at": "2026-12-18T10:00:00Z", "severity": "major", "ticker": "MU", "name": "MU", "type": "probe",
             "label": "Investigation", "title": "x", "link": None, "headlines": 3, "delivery": "dismissed"},
            {"id": "d", "kind": "shock", "at": "2026-12-16T20:00:00Z", "severity": "major", "ticker": "^STI", "name": "STI",
             "move": -0.031, "price": 1, "previousClose": 1, "session": "2026-12-16", "delivery": "sent"},
        ]
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "alerts.json"
            path.write_text(json.dumps(log), encoding="utf-8")
            records = ff.recent_alerts(path, NOW)
            self.assertEqual(ff.recent_alerts(Path(folder) / "missing.json", NOW), [])
        self.assertEqual([record["id"] for record in records], ["a", "b"])
        self.assertEqual(records[0], {"kind": "alert", "type": "news", "id": "a", "ticker": "AMD", "name": "AMD", "severity": "major",
                                      "at": "2026-12-18T09:00:00Z", "label": "Guidance cut", "title": "AMD cuts guidance", "link": None})
        self.assertEqual(ff.alert_text(records[1]), "🚨 S&P 500 −5.2% on the day")
        self.assertEqual(ff.alert_text(records[0]), "⚠️ AMD guidance cut")

    def test_reactions_and_alerts_in_the_lightning_block(self):
        signals = [
            self.row("MU", lastReaction={"date": "2026-12-17", "reactionDate": "2026-12-18", "timing": "after-close", "move": 0.124,
                                         "typical": 0.059, "ratio": 2.1017, "count": 19}),
            self.row("SNDK", lastReaction={"date": "2026-12-17", "reactionDate": "2026-12-18", "timing": "after-close", "move": -0.031,
                                           "typical": None, "ratio": None, "count": 3}),
            self.row("ORCL", lastReaction={"date": "2026-12-10", "reactionDate": "2026-12-11", "timing": "after-close", "move": 0.1,
                                           "typical": 0.09, "ratio": 1.1, "count": 19}),  # an older reaction: not this session
        ]
        alerts = [{"kind": "alert", "type": "news", "id": "a", "ticker": "AMD", "name": "AMD", "severity": "major", "at": "2026-12-18T09:00:00Z",
                   "label": "Guidance cut", "title": "t", "link": None}]
        previous = {"assets": [{"ticker": ticker, "quote": {"asOf": "2026-12-17"}} for ticker in ("MU", "SNDK", "ORCL")]}
        snapshot = {"assets": [], "macro": {}}
        records = ff.collect_triggers(snapshot, signals, None, previous, NOW, False, alerts)
        self.assertEqual([record["kind"] for record in records], ["alert", "reaction", "reaction"])
        self.assertEqual([record["ticker"] for record in records if record["kind"] == "reaction"], ["MU", "SNDK"], "largest move first")
        lines, _seen = ff.render_triggers(records, ff.BriefingFormat(False))
        self.assertEqual(lines, ["• Alerts sent in the last 24 h: ⚠️ AMD guidance cut (/alerts)",
                                 "• Earnings reactions: MU +12.4% (2.1× its typical ±5.9%) · SNDK −3.1% (too few past releases to compare)"])
        self.assertEqual(ff.collect_triggers(snapshot, signals, None, previous, NOW, True, None), [], "the weekend edition has no reactions")
        self.assertEqual([r["kind"] for r in ff.collect_triggers(snapshot, signals, None, {"assets": [{"ticker": "MU", "quote": {"asOf": "2026-12-18"}},
                          {"ticker": "SNDK", "quote": {"asOf": "2026-12-18"}}]}, NOW, False, None)], [], "once per session")


if __name__ == "__main__":
    unittest.main()
