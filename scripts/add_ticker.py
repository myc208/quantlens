#!/usr/bin/env python3
"""Add a ticker to QuantLens, or take one off, in every file that names it (V6.0).

A watchlist ticker is named in three hand-kept files, and they have to agree:

  scripts/watchlist.json            the asset itself (the daily pipeline fetches this list)
  scripts/news_watch.json           the words that name it in a headline (optional; moved over from
                                    "related" when the ticker was a related name such as NVDA)
  src/engines/rotationEngine.js     its rotation group (equities and funds need one; indices have none)

The helper looks the ticker up on Yahoo, builds the asset exactly as the daily run would (a new
ticker the run cannot fetch would be left out of every snapshot), then shows the changes as a diff.
Nothing is written without --write, and every file must pass its own validation first.

    python scripts/add_ticker.py NVDA --group tech
    python scripts/add_ticker.py NVDA --group tech --aliases "Nvidia, NVDA, Jensen Huang" --write
    python scripts/add_ticker.py SOL-USD --write                    # Binance pair SOLUSDT, Crypto group
    python scripts/add_ticker.py 9CI.SI --new-group "SG property" --write
    python scripts/add_ticker.py WPM --remove --write
    python scripts/add_ticker.py --list-groups

Without network, --offline skips Yahoo: give --name (and --class, --currency when the ticker's form
does not say them). The next daily run then fetches it; check that run's log.
"""

from __future__ import annotations

import argparse
import difflib
import json
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Callable

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_fundamentals as ff  # noqa: E402 - path set up above
import news_watch as nw  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
WATCHLIST = Path("scripts/watchlist.json")
NEWS_WATCH = Path("scripts/news_watch.json")
ROTATION = Path("src/engines/rotationEngine.js")
CLASS_ORDER = ("crypto", "equity", "etf", "index")
TIMEZONES = {"America/New_York": "US", "Asia/Singapore": "SG", "Europe/London": "UK"}
CURRENCIES = {"USD", "SGD"}   # the snapshot converts between these two only
QUOTE_TYPES = {"EQUITY": "equity", "ETF": "etf", "MUTUALFUND": "etf", "INDEX": "index", "CRYPTOCURRENCY": "crypto"}
# The benchmarks the engines name, which cannot leave the watchlist (the shock watch's are added from news_watch.json).
BENCHMARKS = frozenset({"^GSPC", "^STI", "BTC-USD"})
ASSET_LINE = re.compile(r'^\s*\{ "ticker": ')
GROUP_LINE = re.compile(r"^(?P<lead>\s*Object\.freeze\(\{ id: '(?P<id>[^']+)', name: '(?P<name>(?:[^'\\]|\\.)*)', "
                        r"tickers: Object\.freeze\(\[)(?P<list>[^\]]*)(?P<tail>\]\) \}\),)$")
FIELDS = ("ticker", "name", "assetClass", "market", "currency", "lotSize", "binanceSymbol", "scoringProfile")


class HelperError(Exception):
    """A problem the user has to fix: the message says what and how."""


# --------------------------------------------------------------------------- #
# The new entry
# --------------------------------------------------------------------------- #

def market_of(ticker: str) -> str:
    if ticker.endswith("-USD"):
        return "CRYPTO"
    if ticker.endswith(".SI"):
        return "SG"
    if ticker.endswith(".L"):
        return "UK"
    if "." in ticker or "=" in ticker:
        raise HelperError(f"{ticker}: only US, SGX (.SI), London (.L) and crypto (-USD) tickers are supported")
    return "US"


def build_entry(ticker: str, info: dict[str, Any] | None, options: argparse.Namespace) -> dict[str, Any]:
    """The watchlist entry, from Yahoo's profile (info) and the command-line overrides."""
    ticker = ticker.strip().upper()
    if not ff.TICKER_RE.match(ticker):
        raise HelperError(f"{ticker!r} is not a Yahoo ticker this pipeline accepts")
    info = info or {}
    market = options.market or market_of(ticker)
    zone = info.get("exchangeTimezoneName")
    if not options.market and market != "CRYPTO" and isinstance(zone, str) and zone:
        if TIMEZONES.get(zone) is None:
            raise HelperError(f"{ticker} trades on {zone} time; QuantLens handles US, SGX and London sessions only")
        market = TIMEZONES[zone]
    asset_class = options.asset_class or QUOTE_TYPES.get(str(info.get("quoteType", "")).upper()) \
        or ("crypto" if market == "CRYPTO" else "index" if ticker.startswith("^") else None)
    if asset_class is None:
        raise HelperError(f"{ticker}: Yahoo's quote type {info.get('quoteType')!r} is not one QuantLens handles; "
                          "give --class equity|etf|index|crypto")
    currency = options.currency or info.get("currency") or ("SGD" if market == "SG" else "USD" if market in {"US", "CRYPTO"} else None)
    if currency in {"GBp", "GBX"}:
        raise HelperError(f"{ticker} is quoted in pence ({currency}); QuantLens does not convert pence. Pick the fund's USD line instead.")
    if not isinstance(currency, str) or currency.upper() not in CURRENCIES:
        raise HelperError(f"{ticker} is priced in {currency or 'an unknown currency'}; QuantLens converts between USD and SGD only "
                          "(give --currency USD or SGD if Yahoo is wrong)")
    name = options.name or info.get("longName") or info.get("shortName")
    if not name:
        raise HelperError(f"{ticker}: give --name")
    name = " ".join(str(name).split())
    binance = None
    if asset_class == "crypto":
        binance = (options.binance or ticker.split("-")[0] + "USDT").upper()
        name = re.sub(r"\s+USD$", "", name) if not options.name else name   # Yahoo's "Solana USD" is the coin "Solana"
    lot = options.lot if options.lot is not None else 0.000001 if asset_class == "crypto" else 100 if market == "SG" else 1
    profile = options.profile or ff.CLASS_PROFILES.get(asset_class)
    return {"ticker": ticker, "name": name, "assetClass": asset_class, "market": market,
            "currency": currency.upper(), "lotSize": lot, "binanceSymbol": binance, "scoringProfile": profile}


def look_up(ticker: str) -> dict[str, Any]:
    """Yahoo's profile of a ticker (network)."""
    try:
        return ff.fetch_info(ff.yf.Ticker(ticker), ticker)
    except Exception as exc:  # noqa: BLE001 - any failure means "not found"
        raise HelperError(f"Yahoo has no profile for {ticker} ({type(exc).__name__}): check the ticker, or use --offline") from None


def verify_on_yahoo(entry: dict[str, Any], history: dict[str, str]) -> list[str]:
    """Build the asset as the daily run would, and validate it. Returns lines to show; raises when it fails."""
    settings = ff.parse_args([])
    settings.early_closes = {}
    now = datetime.now(timezone.utc)
    try:
        asset = ff.fetch_asset(entry, None, settings, history, now)
    except Exception as exc:  # noqa: BLE001
        raise HelperError(f"the daily run could not fetch {entry['ticker']}: {exc}") from None
    problems = ff.validate_asset(asset)
    if problems:
        raise HelperError(f"{entry['ticker']} fetched, but the snapshot would reject it: " + "; ".join(problems[:4]))
    lines = [f"{entry['ticker']}: {len(asset['candles'])} candles and {len(asset['history'])} older closes, last close "
             f"{asset['quote']['lastClose']} {asset['currency']} on {asset['quote']['asOf']}"]
    if asset.get("statusNote"):
        lines.append(f"  note: {asset['statusNote']}")
    if entry["binanceSymbol"]:
        start = (now - timedelta(days=7)).date().isoformat()
        try:
            rows = ff.binance_candles(entry["binanceSymbol"], start, now, settings.request_timeout)
            lines.append(f"  Binance {entry['binanceSymbol']}: {len(rows)} recent daily candles (the backup source)")
        except ff.FetchError as exc:
            raise HelperError(f"{exc}: give the coin's Binance pair with --binance") from None
    return lines


# --------------------------------------------------------------------------- #
# Text edits that keep each file's hand-made layout
# --------------------------------------------------------------------------- #

def fix_commas(lines: list[str], members: list[int]) -> None:
    """Every member line ends in a comma except the last one."""
    for position, index in enumerate(members):
        bare = lines[index].rstrip().rstrip(",")
        lines[index] = bare + ("," if position < len(members) - 1 else "")


def number_text(value: Any) -> str:
    if isinstance(value, float) and not value.is_integer():
        return f"{value:.10f}".rstrip("0").rstrip(".")
    return str(int(value)) if isinstance(value, float) else json.dumps(value)


def watchlist_line(entry: dict[str, Any], template: str) -> str:
    """One watchlist line, its fields lined up with the template line's columns."""
    starts = [template.index(f'"{field}":') for field in FIELDS]
    text = template[:starts[0]]
    for position, field in enumerate(FIELDS):
        value = entry[field]
        piece = f'"{field}": ' + (number_text(value) if field == "lotSize" else json.dumps(value, ensure_ascii=False))
        piece += "," if position < len(FIELDS) - 1 else ""
        if position < len(FIELDS) - 1:
            piece = piece.ljust(max(len(piece) + 1, starts[position + 1] - len(text)))
        text += piece
    return text + " }"


def asset_lines(lines: list[str]) -> list[int]:
    return [i for i, line in enumerate(lines) if ASSET_LINE.match(line)]


def line_entry(line: str) -> dict[str, Any]:
    return json.loads(line.strip().rstrip(","))


def watchlist_add(text: str, entry: dict[str, Any]) -> str:
    lines = text.split("\n")
    members = asset_lines(lines)
    entries = {i: line_entry(lines[i]) for i in members}
    if any(e["ticker"] == entry["ticker"] for e in entries.values()):
        raise HelperError(f"{entry['ticker']} is already on the watchlist")
    new = watchlist_line(entry, lines[members[0]])
    same_block = [i for i in members if (entries[i]["assetClass"], entries[i]["market"]) == (entry["assetClass"], entry["market"])]
    same_class = [i for i in members if entries[i]["assetClass"] == entry["assetClass"]]
    if same_block or same_class:
        lines.insert((same_block or same_class)[-1] + 1, new)
    else:
        rank = CLASS_ORDER.index(entry["assetClass"])
        later = [i for i in members if CLASS_ORDER.index(entries[i]["assetClass"]) > rank]
        if later:
            lines[later[0]:later[0]] = [new, ""]
        else:
            lines[members[-1] + 1:members[-1] + 1] = ["", new]
    fix_commas(lines, asset_lines(lines))
    return "\n".join(lines)


def watchlist_remove(text: str, ticker: str) -> str:
    lines = text.split("\n")
    found = [i for i in asset_lines(lines) if line_entry(lines[i])["ticker"] == ticker]
    if not found:
        raise HelperError(f"{ticker} is not on the watchlist")
    index = found[0]
    del lines[index]
    # A block left empty leaves two blank lines (or a blank line at an edge): keep one or none.
    if index < len(lines) and lines[index].strip() == "" and (index == 0 or lines[index - 1].strip() == "" or lines[index - 1].rstrip().endswith("[")):
        del lines[index]
    elif index > 0 and lines[index - 1].strip() == "" and index < len(lines) and lines[index].strip().startswith("]"):
        del lines[index - 1]
    fix_commas(lines, asset_lines(lines))
    return "\n".join(lines)


def block(lines: list[str], opening: str) -> tuple[int, int]:
    """The line range strictly inside a top-level block that opens with `opening`."""
    start = next(i for i, line in enumerate(lines) if line.startswith(opening))
    end = next(i for i in range(start + 1, len(lines)) if re.match(r"^  [\]}]", lines[i]))
    return start + 1, end


def news_add(text: str, ticker: str, aliases: list[str] | None, order: list[str]) -> tuple[str, list[str] | None]:
    """Add the ticker's aliases (or move a related entry's over). Returns the text and the aliases used."""
    lines = text.split("\n")
    first, end = block(lines, '  "related": [')
    related = [i for i in range(first, end) if line_entry(lines[i])["ticker"] == ticker]
    if related:
        moved = line_entry(lines[related[0]])["aliases"]
        aliases = aliases or moved
        del lines[related[0]]
        first, end = block(lines, '  "related": [')
        fix_commas(lines, list(range(first, end)))
    if aliases:
        first, end = block(lines, '  "aliases": {')
        keys = {json.loads("{" + lines[i].strip().rstrip(",") + "}").popitem()[0]: i for i in range(first, end)}
        before = [keys[t] for t in order[:order.index(ticker)] if t in keys]
        at = (before[-1] + 1) if before else end
        lines.insert(at, f"    {json.dumps(ticker)}: {json.dumps(aliases, ensure_ascii=False)}")
        first, end = block(lines, '  "aliases": {')
        fix_commas(lines, list(range(first, end)))
    return "\n".join(lines), aliases


def news_remove(text: str, ticker: str) -> str:
    lines = text.split("\n")
    first, end = block(lines, '  "aliases": {')
    for i in range(first, end):
        if json.loads("{" + lines[i].strip().rstrip(",") + "}").popitem()[0] == ticker:
            del lines[i]
            break
    first, end = block(lines, '  "aliases": {')
    fix_commas(lines, list(range(first, end)))
    first, end = block(lines, '  "related": [')
    for i in range(first, end):
        entry = line_entry(lines[i])
        if ticker in entry["moves"]:
            entry["moves"] = [t for t in entry["moves"] if t != ticker]
            lines[i] = "    " + json.dumps(entry, ensure_ascii=False)
    fix_commas(lines, list(range(first, end)))
    return "\n".join(lines)


def read_groups(js: str) -> list[dict[str, Any]]:
    groups = []
    for number, line in enumerate(js.split("\n")):
        match = GROUP_LINE.match(line)
        if match:
            tickers = re.findall(r"'([^']+)'", match["list"])
            groups.append({"line": number, "id": match["id"], "name": match["name"].replace("\\'", "'"), "tickers": tickers})
    return groups


def group_line(lead: str, group_id: str, name: str, tickers: list[str]) -> str:
    quoted = ", ".join(f"'{t}'" for t in tickers)
    safe = name.replace("\\", "\\\\").replace("'", "\\'")
    return f"{lead}Object.freeze({{ id: '{group_id}', name: '{safe}', tickers: Object.freeze([{quoted}]) }}),"


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")


def groups_add(js: str, ticker: str, group_id: str | None, new_group: str | None) -> tuple[str, str]:
    lines = js.split("\n")
    groups = read_groups(js)
    if not groups:
        raise HelperError(f"no rotation groups found in {ROTATION}: its layout changed, edit it by hand")
    lead = GROUP_LINE.match(lines[groups[0]["line"]])["lead"].split("Object")[0]
    if new_group:
        new_id = slug(new_group)
        same = next((g for g in groups if g["id"] == new_id or g["name"].lower() == new_group.strip().lower()), None)
        if not new_id or same is not None:
            raise HelperError(f"a rotation group like {new_group.strip()!r} already exists: use --group {same['id'] if same else '...'}")
        lines.insert(groups[-1]["line"] + 1, group_line(lead, new_id, new_group.strip(), [ticker]))
        return "\n".join(lines), new_group.strip()
    match = next((g for g in groups if g["id"] == group_id), None)
    if match is None:
        raise HelperError(f"no rotation group {group_id!r}; the groups are {', '.join(g['id'] for g in groups)} (or use --new-group NAME)")
    lines[match["line"]] = group_line(lead, match["id"], match["name"], match["tickers"] + [ticker])
    return "\n".join(lines), match["name"]


def groups_remove(js: str, ticker: str) -> str:
    lines = js.split("\n")
    for group in read_groups(js):
        if ticker in group["tickers"]:
            lead = GROUP_LINE.match(lines[group["line"]])["lead"].split("Object")[0]
            left = [t for t in group["tickers"] if t != ticker]
            if left:
                lines[group["line"]] = group_line(lead, group["id"], group["name"], left)
            else:
                del lines[group["line"]]
            break
    return "\n".join(lines)


# --------------------------------------------------------------------------- #
# Checks
# --------------------------------------------------------------------------- #

def check_files(watchlist_text: str, news_text: str, js: str) -> list[str]:
    """Each file's own validation, plus: every tradable asset sits in exactly one rotation group."""
    try:
        watchlist = json.loads(watchlist_text)
        config = json.loads(news_text)
    except ValueError as exc:
        return [f"the edited files are not valid JSON ({exc})"]
    errors = ff.validate_watchlist(watchlist)
    tickers = {a["ticker"] for a in watchlist.get("assets", []) if isinstance(a, dict)}
    errors += nw.validate_watch_config(config, tickers)
    placed: dict[str, int] = {}
    for group in read_groups(js):
        for ticker in group["tickers"]:
            placed[ticker] = placed.get(ticker, 0) + 1
            if ticker not in tickers:
                errors.append(f"rotation group {group['id']} names {ticker}, which is not on the watchlist")
    for asset in watchlist.get("assets", []):
        if asset.get("assetClass") != "index" and placed.get(asset.get("ticker"), 0) != 1:
            errors.append(f"{asset.get('ticker')} must be in exactly one rotation group (it is in {placed.get(asset.get('ticker'), 0)})")
    return errors


def protected(news_text: str) -> set[str]:
    return set(BENCHMARKS) | {spec["ticker"] for spec in json.loads(news_text).get("shocks", []) if isinstance(spec, dict)}


# --------------------------------------------------------------------------- #
# Entry point
# --------------------------------------------------------------------------- #

def parse_args(argv: list[str] | None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("ticker", nargs="?", help="the Yahoo ticker: NVDA, D05.SI, CSPX.L, SOL-USD, ^N225 is not supported")
    parser.add_argument("--remove", action="store_true", help="take the ticker off instead")
    parser.add_argument("--write", action="store_true", help="write the changes (without it, only show them)")
    parser.add_argument("--group", help="the rotation group id to join (see --list-groups); crypto defaults to crypto")
    parser.add_argument("--new-group", help="start a new rotation group with this name")
    parser.add_argument("--aliases", help="comma-separated words that name it in a headline, e.g. \"Nvidia, NVDA, Jensen Huang\"")
    parser.add_argument("--offline", action="store_true", help="skip the Yahoo lookup and the fetch check")
    parser.add_argument("--name")
    parser.add_argument("--class", dest="asset_class", choices=sorted(ff.ASSET_CLASSES))
    parser.add_argument("--market", choices=sorted(ff.MARKETS))
    parser.add_argument("--currency", type=str.upper, choices=sorted(CURRENCIES))
    parser.add_argument("--lot", type=float, help="the trading lot (default 1; 100 on SGX; 0.000001 for coins)")
    parser.add_argument("--binance", help="the coin's Binance pair (default: the coin + USDT)")
    parser.add_argument("--profile", choices=sorted(ff.EQUITY_PROFILES), help="an equity's scoring profile override")
    parser.add_argument("--list-groups", action="store_true", help="list the rotation groups and exit")
    return parser.parse_args(argv)


def run(options: argparse.Namespace, root: Path = ROOT, lookup: Callable[[str], dict[str, Any]] = look_up,
        verify: Callable[[dict[str, Any], dict[str, str]], list[str]] = verify_on_yahoo, out=print) -> int:
    paths = {"watchlist": root / WATCHLIST, "news": root / NEWS_WATCH, "rotation": root / ROTATION}
    before = {key: path.read_text(encoding="utf-8") for key, path in paths.items()}
    if options.list_groups:
        for group in read_groups(before["rotation"]):
            out(f"{group['id']:<14} {group['name']:<20} {', '.join(group['tickers'])}")
        return 0
    if not options.ticker:
        raise HelperError("name a ticker (or --list-groups)")
    ticker = options.ticker.strip().upper()
    after = dict(before)
    if options.remove:
        if ticker in protected(before["news"]):
            raise HelperError(f"{ticker} is a benchmark or a market-shock gauge the engines rely on; it stays")
        after["watchlist"] = watchlist_remove(before["watchlist"], ticker)
        after["news"] = news_remove(before["news"], ticker)
        after["rotation"] = groups_remove(before["rotation"], ticker)
        summary = [f"Taking {ticker} off the watchlist, its headline words and its rotation group."]
    else:
        if ticker in {a.get("ticker") for a in json.loads(before["watchlist"])["assets"]}:
            raise HelperError(f"{ticker} is already on the watchlist")
        info = None if options.offline else lookup(ticker)
        entry = build_entry(ticker, info, options)
        summary = [f"Adding {entry['ticker']}: {entry['name']} ({entry['assetClass']}, {entry['market']}, {entry['currency']}, lot {number_text(entry['lotSize'])})"]
        after["watchlist"] = watchlist_add(before["watchlist"], entry)
        order = [a["ticker"] for a in json.loads(after["watchlist"])["assets"]]
        aliases = [word.strip() for word in options.aliases.split(",") if word.strip()] if options.aliases else None
        after["news"], used = news_add(before["news"], entry["ticker"], aliases, order)
        summary.append(f"Headline words: {', '.join(used)}" if used else
                       f"Headline words: none given, so the news watch uses {', '.join(nw.default_aliases(entry))}")
        group_id = options.group or ("crypto" if entry["assetClass"] == "crypto" and not options.new_group else None)
        if entry["assetClass"] == "index":
            if group_id or options.new_group:
                raise HelperError("indices are not in rotation groups: leave out --group")
        elif not (group_id or options.new_group):
            raise HelperError("choose a rotation group: --group ID (see --list-groups) or --new-group NAME")
        else:
            after["rotation"], joined = groups_add(before["rotation"], entry["ticker"], group_id, options.new_group)
            summary.append(f"Rotation group: {joined}")
        if not options.offline:
            history = json.loads(before["watchlist"])["history"]
            summary += verify(entry, history)
    errors = check_files(after["watchlist"], after["news"], after["rotation"])
    if errors:
        raise HelperError("the edited files would not pass validation: " + "; ".join(errors))
    for line in summary:
        out(line)
    for key, path in paths.items():
        if after[key] != before[key]:
            rel = path.relative_to(root).as_posix()
            out("".join(difflib.unified_diff(before[key].splitlines(True), after[key].splitlines(True), f"a/{rel}", f"b/{rel}", n=1)).rstrip())
    if not options.write:
        out("\nNothing written: add --write to apply these changes.")
        return 0
    for key, path in paths.items():
        if after[key] != before[key]:
            path.write_text(after[key], encoding="utf-8", newline="\n")
    out("\nWritten. Run both test gates, commit, and the next daily refresh picks it up "
        "(or run the 'Update market data' workflow by hand). If you hold it, add it to QUANTLENS_HOLDINGS too.")
    return 0


def main(argv: list[str] | None = None) -> int:
    try:
        return run(parse_args(argv))
    except HelperError as exc:
        print(f"add_ticker: {exc}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
