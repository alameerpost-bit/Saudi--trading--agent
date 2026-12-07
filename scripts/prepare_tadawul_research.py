"""Create a private, session-indexed research feed from the audited local snapshot."""

import csv
import hashlib
import io
import json
from collections import Counter, defaultdict
from pathlib import Path
import sqlite3
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1] / "data" / "historical"
FACTOR_STEP_TOLERANCE = 1e-5
LOOKBACK = 50


def validate_bars(source, history, symbol):
    if len(source) != len(history):
        raise ValueError(f"row count mismatch: {symbol}")
    for row, bar in zip(source, history):
        market_bar = (row["Date"], *(float(row[k]) for k in ("Open", "High", "Low", "Close", "Adj Close", "Volume")))
        if row["TadawulCode"] != symbol or row["YahooTicker"] != symbol + ".SR" or market_bar != bar:
            raise ValueError(f"price/identity mismatch: {symbol} {row['Date']}")


def reasons_for_bar(row, bar, previous_factor):
    factor = bar[5] / bar[4]
    reasons = []
    if bar[6] == 0:
        prices = bar[1:5]
        reasons.append("zero_volume_flat" if min(prices) == max(prices) else "zero_volume_nonflat")
    if float(row["Dividends"]):
        reasons.append("reported_dividend")
    if float(row["Stock Splits"]):
        reasons.append("reported_split")
    if previous_factor is not None and abs(factor / previous_factor - 1) > FACTOR_STEP_TOLERANCE:
        if not any(reason.startswith("reported_") for reason in reasons):
            reasons.append("unexplained_factor_step")
    return reasons, factor


def build_feed(db, manifest, archive):
    benchmark = db.execute(
        "SELECT session,open,high,low,close,volume FROM bars WHERE symbol='TASI' ORDER BY session"
    ).fetchall()
    dates = [bar[0] for bar in benchmark]
    stocks, counts = {}, Counter()
    affected_dates = defaultdict(Counter)
    days_seen = Counter()
    for member in manifest["stock_members"]:
        symbol = Path(member).name.split(".")[0]
        with archive.open(member) as stream, io.TextIOWrapper(stream, encoding="utf-8-sig", newline="") as wrapper:
            source = list(csv.DictReader(wrapper))
        history = db.execute(
            "SELECT session,open,high,low,close,adjusted_close,volume FROM bars WHERE symbol=? ORDER BY session", (symbol,)
        ).fetchall()
        validate_bars(source, history, symbol)
        rows = dict(zip((bar[0] for bar in history), zip(source, history)))
        previous_factor = None
        run = 0
        start, end = history[0][0], history[-1][0]
        feed = []
        for day in dates:
            if day < start:
                feed.append(["before_first_observation"])
                counts["before_first_observation"] += 1
                continue
            days_seen[day] += 1
            if day not in rows:
                reason = "after_last_observation" if day > end else "missing_bar_inside_series"
                affected_dates[reason][day] += 1
                counts[reason] += 1
                feed.append([reason])
                previous_factor = None
                run = 0
                continue
            row, bar = rows[day]
            reasons, previous_factor = reasons_for_bar(row, bar, previous_factor)
            for reason in reasons:
                affected_dates[reason][day] += 1
                counts[reason] += 1
            if reasons:
                # A prior signal is never cancelled using a future event. The
                # simulator first sees this quarantine on the affected session.
                feed.append(reasons)
                run = 0
                continue
            feed.append([bar[1], bar[2], bar[3], bar[4], bar[6]])
            run += 1
            counts["usable_bars"] += 1
            if run >= LOOKBACK:
                counts["eligible_decision_days_after_warmup"] += 1
        stocks[symbol] = feed
    return benchmark, stocks, {
        "counts": dict(counts),
        "event_dates": {reason: dict(sorted(days.items())) for reason, days in affected_dates.items()},
        "broad_zero_volume_dates": {
            day: count for day, count in sorted(affected_dates["zero_volume_flat"].items())
            if count * 2 >= days_seen[day]
        },
        "membership": "Dec 6 2026 universe only; first/last observed prices do not prove listing/delisting",
        "price_basis": "exported OHLC; no absolute Adj Close factors or later splits applied to past signals",
        "nominal_price_limit": "archived OHLC may be retrospectively split-normalized; exchange lots/prices not independently verified",
    }


def main():
    with sqlite3.connect((ROOT / "tadawul-2026-12-06.sqlite").as_uri() + "?mode=ro", uri=True) as db:
        if db.execute("PRAGMA quick_check").fetchone() != ("ok",):
            raise ValueError("invalid SQLite snapshot")
        manifest = json.loads(db.execute("SELECT report FROM manifest").fetchone()[0])
        for source in manifest["inputs"].values():
            with (ROOT / Path(source["name"]).name).open("rb") as stream:
                if hashlib.file_digest(stream, "sha256").hexdigest() != source["sha256"]:
                    raise ValueError(f"source fingerprint mismatch: {source['name']}")
        with ZipFile(ROOT / Path(manifest["inputs"]["stocks"]["name"]).name) as archive:
            benchmark, stocks, report = build_feed(db, manifest, archive)
    feed = {"benchmark": benchmark, "stocks": stocks, "report": report, "inputs": manifest["inputs"]}
    with (ROOT / "segmented-walk-forward-feed.json").open("x") as out:
        json.dump(feed, out, separators=(",", ":"))
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()
