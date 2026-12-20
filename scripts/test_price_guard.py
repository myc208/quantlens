#!/usr/bin/env python3
"""Unit tests for V6.0's price-glitch guard and backup prices (Gate 1).

    python -m unittest discover -s scripts -p "test_*.py"

The guard drops a close that jumps and comes straight back, and holds back a last close that moved
too far for anything to confirm yet; a genuine move is accepted one session later. When Yahoo
fails, coins are extended from Binance and US indices from FRED, only after the backup agrees with
the previous snapshot on the days both have. No test touches the network.
"""

from __future__ import annotations

import json
import math
import sys
import unittest
import urllib.error
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_fundamentals as ff  # noqa: E402 - path set up above

NOW = datetime(2026, 12, 20, 1, 0, tzinfo=timezone.utc)


def days(count: int, end: str = "2026-12-18", step: int = 1) -> list[str]:
    last = date.fromisoformat(end)
    return [(last - timedelta(days=step * (count - 1 - i))).isoformat() for i in range(count)]


def rows_from(closes: list[float], end: str = "2026-12-18") -> list[list]:
    return [[day, close, close, close, close, 100] for day, close in zip(days(len(closes), end), closes)]


def calm(count: int, start: float = 100.0, wiggle: float = 0.01) -> list[float]:
    """Closes that alternate up and down by `wiggle`: a robust daily sigma of about 1%."""
    closes, price = [], start
    for i in range(count):
        price *= 1 + (wiggle if i % 2 else -wiggle)
        closes.append(round(price, 4))
    return closes


class Guard(unittest.TestCase):
    def test_the_limit_is_the_class_floor_or_eight_robust_sigmas(self):
        quiet = rows_from(calm(260))
        self.assertEqual(ff.glitch_limit(quiet, "equity"), 0.35)
        self.assertEqual(ff.glitch_limit(quiet, "index"), 0.15)
        # 253 closes give 252 moves that alternate |log 1.06| and |log 0.94|: the median is their mean.
        wild = rows_from(calm(253, wiggle=0.06))
        median = (abs(math.log(1.06)) + abs(math.log(0.94))) / 2
        self.assertAlmostEqual(ff.glitch_limit(wild, "equity"), math.exp(8 * 1.4826 * median) - 1, places=3)
        self.assertGreater(ff.glitch_limit(wild, "equity"), 0.35)
        self.assertEqual(ff.glitch_limit(rows_from([100, 101, 102]), "crypto"), 0.45)

    def test_a_spike_that_comes_straight_back_is_dropped(self):
        closes = calm(60)
        closes[40] = closes[39] * 10          # a bad print, ×10 for one day
        rows = rows_from(closes)
        kept, notes = ff.guard_glitches(rows, "equity")
        self.assertEqual(len(kept), 59)
        self.assertNotIn(rows[40][0], [row[0] for row in kept])
        self.assertEqual(len(notes), 1)
        self.assertIn(f"dropped the close of {rows[40][0]}", notes[0])
        # A drop to near zero and back is dropped the same way.
        closes = calm(60)
        closes[30] = closes[29] * 0.01
        self.assertEqual(len(ff.guard_glitches(rows_from(closes), "equity")[0]), 59)

    def test_a_crash_that_holds_is_kept_and_only_the_unconfirmed_last_close_waits(self):
        closes = calm(60)
        closes[-1] = closes[-2] * 0.45        # −55% on the last session: nothing can confirm it yet
        kept, notes = ff.guard_glitches(rows_from(closes), "equity")
        self.assertEqual(len(kept), 59)
        self.assertIn("held back the close of 2026-12-18", notes[0])
        self.assertIn("−55.0%".replace("−", "-"), notes[0])
        # The next session stays down: the crash is confirmed and both closes are kept.
        confirmed = closes + [closes[-1] * 1.02]
        kept, notes = ff.guard_glitches(rows_from(confirmed, end="2026-12-19"), "equity")
        self.assertEqual((len(kept), notes), (61, []))
        # An ordinary big day for the class is never touched.
        closes = calm(60)
        closes[-1] = closes[-2] * 1.30
        self.assertEqual(ff.guard_glitches(rows_from(closes), "equity")[1], [])
        self.assertEqual(len(ff.guard_glitches(rows_from(closes), "index")[0]), 59, "30% is beyond an index's 15%")

    def test_fetch_asset_applies_the_guard_and_says_so(self):
        closes = calm(260)
        closes[-1] = closes[-2] * 3
        stamps = [datetime.fromisoformat(day).replace(tzinfo=timezone.utc) for day in days(260, "2026-12-18")]
        import pandas as pd
        frame = pd.DataFrame({"Open": closes, "High": closes, "Low": closes, "Close": closes, "Volume": [1000] * 260,
                              "Dividends": [0.0] * 260, "Stock Splits": [0.0] * 260}, index=pd.DatetimeIndex(stamps))
        entry = {"ticker": "TEST", "assetClass": "crypto", "market": "CRYPTO", "currency": "USD", "lotSize": 0.0001,
                 "binanceSymbol": "TESTUSDT", "name": "Test coin"}
        settings = mock.Mock(request_timeout=5, max_retries=1, retry_delay=0, early_closes={})
        with mock.patch.object(ff, "fetch_history", lambda *a, **k: frame), \
                mock.patch.object(ff, "fetch_info", lambda *a, **k: {"currency": "USD", "marketCap": 1}), \
                self.assertLogs(ff.LOG, level="WARNING") as logged:
            asset = ff.fetch_asset(entry, None, settings, {"period": "5y", "interval": "1d"}, NOW)
        self.assertEqual(asset["quote"]["asOf"], "2026-12-17")
        self.assertEqual(asset["status"], "fresh")
        self.assertTrue(asset["statusNote"].startswith("Price guard: held back the close of 2026-12-18"))
        self.assertIn("price guard", logged.output[0])
        self.assertEqual(ff.validate_asset(asset), [])


class FakeResponse:
    def __init__(self, body: bytes):
        self.body = body

    def read(self, limit=None):
        return self.body

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


class FakeOpener:
    def __init__(self, body: bytes | None = None, error: BaseException | None = None):
        self.body, self.error, self.urls = body, error, []

    def open(self, request, timeout=None):
        self.urls.append(request.full_url)
        if self.error is not None:
            raise self.error
        return FakeResponse(self.body)


def klines(start: str, closes: list[float]) -> bytes:
    rows = []
    for offset, close in enumerate(closes):
        opened = int(datetime.fromisoformat(f"{start}T00:00:00+00:00").timestamp() * 1000) + offset * 86_400_000
        rows.append([opened, str(close * 0.99), str(close * 1.02), str(close * 0.97), str(close), "10.5", opened + 86_399_999,
                     str(close * 1000), 100, "5", "5", "0"])
    return json.dumps(rows).encode()


def previous_asset(ticker: str, asset_class: str, closes: list[float], end: str) -> dict:
    candles = rows_from(closes, end)
    return {"ticker": ticker, "name": ticker, "assetClass": asset_class, "market": "CRYPTO" if asset_class == "crypto" else "US",
            "currency": "USD", "financialCurrency": "USD", "sector": None, "industry": None,
            "scoringProfile": "CRYPTO" if asset_class == "crypto" else "INDEX", "lotSize": 1, "binanceSymbol": "BTCUSDT" if asset_class == "crypto" else None,
            "status": "fresh", "statusNote": None, "fundamentalsPeriod": None,
            "quote": {"lastClose": candles[-1][4], "previousClose": candles[-2][4], "asOf": candles[-1][0]},
            "fundamentals": ff.empty_fundamentals(), "candles": candles, "history": [], "dividends": [],
            "news": ff.empty_news("x"), "forecast": ff.empty_forecast("x"), "events": ff.empty_events("x")}


class Backup(unittest.TestCase):
    ENTRY = {"ticker": "BTC-USD", "assetClass": "crypto", "market": "CRYPTO", "lotSize": 0.0001, "binanceSymbol": "BTCUSDT"}

    def test_binance_candles_are_completed_utc_days_with_quote_volume(self):
        opener = FakeOpener(klines("2026-12-17", [100.0, 101.0, 102.0, 103.0]))
        rows = ff.binance_candles("BTCUSDT", "2026-12-17", NOW, 5, opener)
        self.assertEqual([row[0] for row in rows], ["2026-12-17", "2026-12-18", "2026-12-19"], "20 Dec is still trading")
        self.assertEqual(rows[0], ["2026-12-17", 99.0, 102.0, 97.0, 100.0, 100000])
        self.assertIn("data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1d", opener.urls[0])
        with self.assertRaises(ff.FetchError) as raised:
            ff.binance_candles("BTCUSDT", "2026-12-17", NOW, 5, FakeOpener(error=urllib.error.HTTPError("u", 451, "x", None, None)))
        self.assertEqual(str(raised.exception), "Binance BTCUSDT: HTTP 451")

    def test_a_coin_is_extended_from_binance_when_the_sources_agree(self):
        previous = previous_asset("BTC-USD", "crypto", calm(300, start=100.0), "2026-12-17")
        last = previous["candles"][-1][4]
        shared = [row[4] for row in previous["candles"][-7:]]
        opener = FakeOpener(klines("2026-12-11", shared + [last * 1.01, last * 1.03]))
        asset = ff.extend_with_backup(previous, self.ENTRY, "HTTP 500", NOW, {}, 5, opener)
        self.assertEqual(asset["quote"], {"lastClose": round(last * 1.03, 4), "previousClose": round(last * 1.01, 4), "asOf": "2026-12-19"})
        self.assertEqual(asset["status"], "stale")
        self.assertIn("2 newer closes to 2026-12-19 came from Binance (BTCUSDT, in USDT)", asset["statusNote"])
        self.assertIn("carried over from the snapshot of 2026-12-17", asset["statusNote"])
        self.assertEqual(ff.validate_asset(asset), [])
        self.assertEqual(len(asset["candles"]), 302)
        self.assertEqual(asset["candles"][-3][0], "2026-12-17")

    def test_a_backup_that_disagrees_or_adds_nothing_is_not_used(self):
        previous = previous_asset("BTC-USD", "crypto", calm(300), "2026-12-17")
        shared = [row[4] * 1.05 for row in previous["candles"][-7:]]   # 5% off on the shared days
        with self.assertLogs(ff.LOG, level="WARNING") as logged:
            self.assertIsNone(ff.extend_with_backup(previous, self.ENTRY, "x", NOW, {}, 5, FakeOpener(klines("2026-12-11", shared + [200.0]))))
        self.assertIn("differs by 5.0%", logged.output[0])
        same = [row[4] for row in previous["candles"][-7:]]
        self.assertIsNone(ff.extend_with_backup(previous, self.ENTRY, "x", NOW, {}, 5, FakeOpener(klines("2026-12-11", same[:-1]))))
        old = previous_asset("BTC-USD", "crypto", calm(300), "2026-09-01")
        self.assertIsNone(ff.extend_with_backup(old, self.ENTRY, "x", NOW, {}, 5, FakeOpener(error=AssertionError("not called"))))
        equity = {**self.ENTRY, "ticker": "AMD", "assetClass": "equity", "binanceSymbol": None}
        self.assertIsNone(ff.extend_with_backup(previous, equity, "x", NOW, {}, 5, FakeOpener(error=AssertionError("not called"))))

    def test_us_indices_come_from_fred_with_the_key_only(self):
        previous = previous_asset("^GSPC", "index", calm(300, start=6000.0, wiggle=0.004), "2026-12-17")
        entry = {"ticker": "^GSPC", "assetClass": "index", "market": "US", "lotSize": 1, "binanceSymbol": None}
        shared = [(row[0], row[4]) for row in previous["candles"][-3:]]
        body = json.dumps({"observations": [{"date": day, "value": f"{close:.2f}"} for day, close in shared]
                           + [{"date": "2026-12-18", "value": f"{shared[-1][1] * 1.004:.2f}"}, {"date": "2026-12-19", "value": "."}]}).encode()
        self.assertIsNone(ff.extend_with_backup(previous, entry, "x", NOW, {}, 5, FakeOpener(error=AssertionError("no key, no call"))))
        opener = FakeOpener(body)
        asset = ff.extend_with_backup(previous, entry, "HTTP 404", NOW, {"FRED_API_KEY": "abc123"}, 5, opener)
        self.assertEqual(asset["quote"]["asOf"], "2026-12-18")
        self.assertEqual(asset["candles"][-1][1:], [asset["quote"]["lastClose"]] * 4 + [0], "closes only")
        self.assertIn("FRED (SP500, closes only)", asset["statusNote"])
        self.assertIn("series_id=SP500", opener.urls[0])
        self.assertEqual(ff.parse_fred_observations(body, "SP500", levels=True)[-1][0], "2026-12-18")

    def test_the_backfill_step_patches_carried_over_indices_and_writes_a_valid_snapshot(self):
        snapshot = ff.load_json(ff.DEFAULT_OUTPUT)
        index = next(i for i, asset in enumerate(snapshot["assets"]) if asset["ticker"] == "^GSPC")
        gspc = snapshot["assets"][index]
        last = gspc["candles"][-1]
        carried = ff.carry_over(gspc, {"ticker": "^GSPC", "lotSize": gspc["lotSize"], "binanceSymbol": None}, "HTTP 500")
        snapshot["assets"][index] = carried
        next_day = (date.fromisoformat(last[0]) + timedelta(days=1)).isoformat()
        body = json.dumps({"observations": [{"date": row[0], "value": f"{row[4]:.2f}"} for row in gspc["candles"][-3:]]
                           + [{"date": next_day, "value": f"{last[4] * 0.99:.2f}"}]}).encode()
        written = {}
        settings = mock.Mock(output=Path("snapshot.json"), request_timeout=5)
        with mock.patch.dict(ff.os.environ, {"FRED_API_KEY": "abc123"}), \
                mock.patch.object(ff, "load_json", lambda _path: snapshot), \
                mock.patch.object(ff, "write_snapshot", lambda data, path: written.update(data=data)):
            self.assertEqual(ff.run_backfill(settings, now=datetime.fromisoformat(f"{next_day}T23:00:00+00:00"), opener=FakeOpener(body)), 0)
        patched = written["data"]["assets"][index]
        self.assertEqual(patched["quote"]["asOf"], next_day)
        self.assertIn("came from FRED (SP500, closes only)", patched["statusNote"])
        with mock.patch.dict(ff.os.environ, {"FRED_API_KEY": ""}):
            self.assertEqual(ff.run_backfill(settings), 0)


if __name__ == "__main__":
    unittest.main()
