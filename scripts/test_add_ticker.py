#!/usr/bin/env python3
"""Unit tests for V6.0's add_ticker.py helper (Gate 1).

    python -m unittest discover -s scripts -p "test_*.py"

Each test edits copies of the committed watchlist, news-watch settings and rotation groups in a
temporary folder, with Yahoo faked: the layout of each file is kept, the result passes every
file's own validation, and nothing is written without --write.
"""

from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import add_ticker as at  # noqa: E402 - path set up above

ROOT = Path(__file__).resolve().parent.parent
PROFILES = {
    "NVDA": {"quoteType": "EQUITY", "longName": "NVIDIA Corporation", "currency": "USD", "exchangeTimezoneName": "America/New_York"},
    "SOL-USD": {"quoteType": "CRYPTOCURRENCY", "shortName": "Solana USD", "currency": "USD"},
    "9CI.SI": {"quoteType": "EQUITY", "longName": "CapitaLand Investment Limited", "currency": "SGD"},
    "VWRA.L": {"quoteType": "ETF", "longName": "Vanguard FTSE All-World UCITS ETF", "currency": "USD"},
    "VUSA.L": {"quoteType": "ETF", "longName": "Vanguard S&P 500 UCITS ETF", "currency": "GBp"},
    "^N100": {"quoteType": "INDEX", "longName": "Euronext 100", "currency": "EUR", "exchangeTimezoneName": "Europe/Paris"},
    "^FTAW": {"quoteType": "INDEX", "longName": "FTSE All-World", "currency": "GBP", "exchangeTimezoneName": "Europe/London"},
}


class Helper(unittest.TestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp())
        for rel in (at.WATCHLIST, at.NEWS_WATCH, at.ROTATION):
            (self.folder / rel).parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / rel, self.folder / rel)
        self.verified, self.printed = [], []

    def tearDown(self):
        shutil.rmtree(self.folder, ignore_errors=True)

    def text(self, rel):
        return (self.folder / rel).read_text(encoding="utf-8")

    def run_helper(self, *argv):
        def verify(entry, history):
            self.verified.append((entry, history))
            return [f"{entry['ticker']}: checked"]

        return at.run(at.parse_args(list(argv)), self.folder, lookup=lambda t: PROFILES[t], verify=verify, out=self.printed.append)

    def assets(self):
        return json.loads(self.text(at.WATCHLIST))["assets"]

    def test_nothing_is_written_without_write(self):
        before = {rel: self.text(rel) for rel in (at.WATCHLIST, at.NEWS_WATCH, at.ROTATION)}
        self.assertEqual(self.run_helper("NVDA", "--group", "tech"), 0)
        self.assertEqual({rel: self.text(rel) for rel in before}, before)
        shown = "\n".join(self.printed)
        self.assertIn('+    { "ticker": "NVDA",     "name": "NVIDIA Corporation", ', shown)
        self.assertIn("Nothing written", shown)
        self.assertEqual(self.verified[0][1], {"period": "5y", "interval": "1d"}, "the fetch check uses the watchlist's history")

    def test_adding_a_us_stock_keeps_the_layout_and_moves_its_related_entry(self):
        self.run_helper("NVDA", "--group", "tech", "--write")
        lines = self.text(at.WATCHLIST).split("\n")
        new = next(line for line in lines if '"NVDA"' in line)
        cat = next(line for line in lines if '"CAT"' in line)
        self.assertEqual(lines.index(new), lines.index(cat) + 1, "at the end of the US equity block")
        for field in at.FIELDS[1:]:
            self.assertEqual(new.index(f'"{field}":'), cat.index(f'"{field}":'), f"{field} lines up")
        self.assertTrue(new.endswith("},") and lines[lines.index(new) + 1] == "")
        self.assertEqual(self.assets()[-1]["ticker"], "^STI")
        self.assertEqual(next(a for a in self.assets() if a["ticker"] == "NVDA"),
                         {"ticker": "NVDA", "name": "NVIDIA Corporation", "assetClass": "equity", "market": "US", "currency": "USD",
                          "lotSize": 1, "binanceSymbol": None, "scoringProfile": None})
        config = json.loads(self.text(at.NEWS_WATCH))
        self.assertEqual(config["aliases"]["NVDA"], ["Nvidia", "NVDA", "Jensen Huang"])
        self.assertNotIn("NVDA", [entry["ticker"] for entry in config["related"]])
        self.assertIn("'TSLA', 'NVDA']", self.text(at.ROTATION))
        self.assertEqual(at.check_files(self.text(at.WATCHLIST), self.text(at.NEWS_WATCH), self.text(at.ROTATION)), [])

    def test_a_coin_an_sgx_stock_and_a_new_group(self):
        self.run_helper("SOL-USD", "--write")
        sol = next(a for a in self.assets() if a["ticker"] == "SOL-USD")
        self.assertEqual((sol["name"], sol["binanceSymbol"], sol["lotSize"], sol["scoringProfile"]), ("Solana", "SOLUSDT", 0.000001, "CRYPTO"))
        self.assertIn('"lotSize": 0.000001,', self.text(at.WATCHLIST))
        self.assertIn("'AVAX-USD', 'SOL-USD']", self.text(at.ROTATION))
        self.run_helper("9CI.SI", "--new-group", "SG property", "--write")
        stock = next(a for a in self.assets() if a["ticker"] == "9CI.SI")
        self.assertEqual((stock["market"], stock["currency"], stock["lotSize"]), ("SG", "SGD", 100))
        self.assertIn("Object.freeze({ id: 'sg-property', name: 'SG property', tickers: Object.freeze(['9CI.SI']) }),", self.text(at.ROTATION))
        self.assertEqual(at.check_files(self.text(at.WATCHLIST), self.text(at.NEWS_WATCH), self.text(at.ROTATION)), [])

    def test_inputs_it_refuses(self):
        cases = [(("VUSA.L", "--group", "broad-us"), "pence"),
                 (("^N100",), "trades on Europe/Paris time"),
                 (("^FTAW",), "priced in GBP"),
                 (("7203.T", "--offline", "--name", "Toyota"), "only US, SGX"),
                 (("NVDA",), "choose a rotation group"),
                 (("NVDA", "--group", "chips"), "no rotation group 'chips'"),
                 (("NVDA", "--new-group", "Tech & semis"), "already exists"),
                 (("AMD", "--group", "tech"), "already on the watchlist"),
                 (("^GSPC", "--remove"), "benchmark"),
                 (("^IXIC", "--remove"), "benchmark or a market-shock gauge"),
                 (("NFLX", "--remove"), "not on the watchlist")]
        for argv, words in cases:
            with self.subTest(argv=argv), self.assertRaises(at.HelperError) as raised:
                self.run_helper(*argv)
            self.assertIn(words, str(raised.exception))
        self.assertEqual(self.text(at.WATCHLIST), (ROOT / at.WATCHLIST).read_text(encoding="utf-8"), "a refusal writes nothing")

    def test_an_offline_index_and_a_london_fund(self):
        self.run_helper("VWRA.L", "--group", "broad-us", "--write")
        fund = next(a for a in self.assets() if a["ticker"] == "VWRA.L")
        self.assertEqual((fund["assetClass"], fund["market"], fund["scoringProfile"]), ("etf", "UK", "ETF"))
        self.run_helper("^RUT", "--offline", "--name", "Russell 2000", "--write")
        index = next(a for a in self.assets() if a["ticker"] == "^RUT")
        tickers = [a["ticker"] for a in self.assets()]
        self.assertEqual(tickers.index("^RUT"), tickers.index("^DJI") + 1, "after the US indices, before ^STI")
        self.assertEqual((index["ticker"], index["assetClass"], index["scoringProfile"]), ("^RUT", "index", "INDEX"))
        self.assertEqual(len(self.verified), 1, "--offline skips the fetch check")
        with self.assertRaises(at.HelperError):
            self.run_helper("^RUA", "--offline", "--name", "Russell 3000", "--group", "tech")

    def test_removing_a_ticker_cleans_every_file(self):
        self.run_helper("MU", "--remove", "--write")
        self.assertNotIn("MU", [a["ticker"] for a in self.assets()])
        config = json.loads(self.text(at.NEWS_WATCH))
        self.assertNotIn("MU", config["aliases"])
        self.assertTrue(all("MU" not in entry["moves"] for entry in config["related"]))
        self.assertIn("['SNDK', 'AMD', 'ORCL', 'TSLA']", self.text(at.ROTATION))
        # The last member of a group takes the group with it, and the blank-line layout survives.
        self.run_helper("CAT", "--remove", "--write")
        self.assertNotIn("id: 'industrials'", self.text(at.ROTATION))
        self.assertNotIn("\n\n\n", self.text(at.WATCHLIST))
        self.assertEqual(at.check_files(self.text(at.WATCHLIST), self.text(at.NEWS_WATCH), self.text(at.ROTATION)), [])
        self.run_helper("CSPX.L", "--remove", "--write")
        self.run_helper("VOO", "--remove", "--write")
        text = self.text(at.WATCHLIST)
        self.assertNotIn("\n\n\n", text)
        self.assertNotRegex(text, r"\n\n  \]")
        self.assertEqual(at.check_files(text, self.text(at.NEWS_WATCH), self.text(at.ROTATION)), [])

    def test_add_then_remove_restores_the_files(self):
        originals = {rel: self.text(rel) for rel in (at.WATCHLIST, at.ROTATION)}
        self.run_helper("NVDA", "--group", "tech", "--write")
        self.run_helper("NVDA", "--remove", "--write")
        self.assertEqual({rel: self.text(rel) for rel in originals}, originals)

    def test_the_committed_files_agree_and_the_edited_engine_still_loads(self):
        committed = [(ROOT / rel).read_text(encoding="utf-8") for rel in (at.WATCHLIST, at.NEWS_WATCH, at.ROTATION)]
        self.assertEqual(at.check_files(*committed), [])
        self.run_helper("NVDA", "--group", "tech", "--write")
        node = shutil.which("node")
        if node is None:
            self.skipTest("node is not installed")
        engine = (self.folder / at.ROTATION).as_uri()
        script = f"import('{engine}').then(m => console.log(JSON.stringify(m.ROTATION_GROUPS[0].tickers)))"
        shutil.copytree(ROOT / "src" / "core", self.folder / "src" / "core")
        for path in (ROOT / "src" / "engines").glob("*.js"):
            target = self.folder / "src" / "engines" / path.name
            if not target.exists():
                shutil.copyfile(path, target)
        result = subprocess.run([node, "--input-type=module", "-e", script], capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout), ["SNDK", "MU", "AMD", "ORCL", "TSLA", "NVDA"])


if __name__ == "__main__":
    unittest.main()
