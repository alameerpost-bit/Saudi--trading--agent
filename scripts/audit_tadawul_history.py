"""Audit the supplied snapshot and select a fixed, contiguous research cohort."""
import argparse
import csv
from datetime import date
import hashlib
import io
import json
from collections import Counter
from pathlib import Path, PurePosixPath
import re
import sqlite3
from zipfile import ZipFile

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("start", type=date.fromisoformat)
parser.add_argument("end", type=date.fromisoformat)
parser.add_argument("--data-dir", type=Path, default=Path(__file__).resolve().parents[1] / "data" / "historical")
args = parser.parse_args()
if args.start >= args.end:
    parser.error("start must be before end")
ROOT = args.data_dir.resolve()
START, END = args.start.isoformat(), args.end.isoformat()
FACTOR_TOLERANCE = 1e-5
db = sqlite3.connect((ROOT / "tadawul-2026-12-06.sqlite").as_uri() + "?mode=ro", uri=True)
manifest = json.loads(db.execute("SELECT report FROM manifest").fetchone()[0])
if db.execute("PRAGMA quick_check").fetchone() != ("ok",):
    raise ValueError("snapshot failed SQLite quick_check")
for source in manifest["inputs"].values():
    path = ROOT / Path(source["name"]).name
    with path.open("rb") as stream:
        if hashlib.file_digest(stream, "sha256").hexdigest() != source["sha256"]:
            raise ValueError(f"input fingerprint mismatch: {path.name}")
sessions = [r[0] for r in db.execute(
    "SELECT session FROM bars WHERE symbol='TASI' AND session BETWEEN ? AND ? ORDER BY session",
    (START, END),
)]
benchmark_dates = {r[0] for r in db.execute("SELECT session FROM bars WHERE symbol='TASI'")}
full = Counter()
excluded = Counter()
candidates = []
missing = Counter()
outside = Counter()
with ZipFile(ROOT / Path(manifest["inputs"]["stocks"]["name"]).name) as archive:
    if damaged := archive.testzip():
        raise ValueError(f"ZIP integrity failure: {damaged}")
    for member in manifest["stock_members"]:
        symbol = re.fullmatch(r"(\d{4,5})\.SR\.csv", PurePosixPath(member).name)[1]
        with archive.open(member) as stream, io.TextIOWrapper(stream, encoding="utf-8-sig", newline="") as wrapper:
            rows = list(csv.DictReader(wrapper))
        source_dates = [r["Date"] for r in rows]
        if any(r["TadawulCode"] != symbol or r["YahooTicker"] != symbol + ".SR" for r in rows):
            raise ValueError(f"archive symbol mismatch: {symbol}")
        if not source_dates or source_dates != sorted(set(source_dates)):
            raise ValueError(f"missing, unordered or duplicate sessions: {symbol}")
        normalized = db.execute(
            "SELECT session,open,high,low,close,adjusted_close,volume FROM bars WHERE symbol=? ORDER BY session",
            (symbol,),
        ).fetchall()
        originals = [
            (r["Date"], *(float(r[k]) for k in ("Open", "High", "Low", "Close", "Adj Close")), float(r["Volume"]))
            for r in rows
        ]
        if originals != normalized:
            raise ValueError(f"snapshot OHLCV mismatch: {symbol}")
        full["dividend_rows"] += sum(float(r["Dividends"]) != 0 for r in rows)
        full["split_rows"] += sum(float(r["Stock Splits"]) != 0 for r in rows)
        full["rows_with_adjustment"] += sum(abs(float(r["Adj Close"]) / float(r["Close"]) - 1) > FACTOR_TOLERANCE for r in rows)
        for r in rows:
            day = r["Date"]
            if day not in benchmark_dates:
                outside[day] += 1
        missing.update(day for day in benchmark_dates.difference(source_dates) if source_dates[0] <= day <= source_dates[-1])
        selected = [r for r in rows if START <= r["Date"] <= END]
        if [r["Date"] for r in selected] != sessions:
            excluded["incomplete_tasi_alignment"] += 1
            continue
        if any(float(r["Volume"]) <= 0 for r in selected):
            excluded["contains_nontrading_volume"] += 1
            continue
        if any(float(r["Dividends"]) != 0 or float(r["Stock Splits"]) != 0 for r in selected):
            excluded["reported_corporate_actions"] += 1
            continue
        factors = [float(r["Adj Close"]) / float(r["Close"]) for r in selected]
        if max(factors) / min(factors) - 1 > FACTOR_TOLERANCE:
            excluded["adjustment_factor_changes"] += 1
            continue
        candidates.append(symbol)
report = {
    "inputs": manifest["inputs"],
    "stocks": manifest["stock_symbols"],
    "stock_rows": manifest["stock_rows"],
    "benchmark_sessions": manifest["coverage"]["TASI"]["rows"],
    "symbols_with_adjusted_close": sum(v["adjusted_close_rows"] > 0 for v in manifest["coverage"].values()),
    "corporate_actions_in_export": dict(full),
    "missing_stock_rows_by_session": dict(sorted(missing.items())),
    "stock_rows_without_benchmark_by_session": dict(sorted(outside.items())),
    "cohort": {
        "window": [START, END],
        "sessions": len(sessions),
        "symbols": sorted(candidates),
        "exclusions_in_order": dict(excluded),
        "factor_relative_tolerance": FACTOR_TOLERANCE,
    },
}
(ROOT / f"archive-quality-{START}-{END}.json").write_text(json.dumps(report, indent=2) + "\n")
print(json.dumps(report,indent=2))
