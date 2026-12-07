"""Measure indicator readiness from the existing segmented feed without fabricating bars."""

import csv
import hashlib
import io
import json
import math
from collections import Counter
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1] / "data" / "historical"
REQUIRED = {
    "day_market_change": 2, "rsi14": 15, "atr14": 15, "sma20": 20,
    "recent_volume_or_turnover20": 20, "prior_range20_or_relative20": 21,
    "rising_sma20_five_sessions_ago": 25, "stock_sma50": 50, "tasi_regime": 50,
    "breakout_prior_50_high": 51,
}


def classify_split(rows, index, session_index):
    current = rows[index]
    if not index:
        return "insufficient_adjacent_prices"
    previous = rows[index - 1]
    prev_index = session_index.get(previous["Date"])
    cur_index = session_index.get(current["Date"])
    if prev_index is None or cur_index != prev_index + 1 or min(float(previous["Volume"]), float(current["Volume"])) <= 0:
        return "insufficient_adjacent_prices"
    gap = math.log(float(current["Open"]) / float(previous["Close"]))
    split = math.log(float(current["Stock Splits"]))
    normalized, nominal = abs(gap), abs(gap + split)
    tolerance = math.log1p(0.05)
    if min(normalized, nominal) > tolerance or abs(normalized - nominal) < tolerance:
        return "ambiguous"
    return "closer_to_split_normalized" if normalized < nominal else "closer_to_nominal"


def analyze_readiness(feed, folds):
    dates = [row[0] for row in feed["benchmark"]]
    report = {}
    for fold in folds:
        start = dates.index(fold["from"])
        stop = dates.index(fold["to"])
        eligible = Counter()
        interruptions = Counter()
        warmup_attribution = Counter()
        for rows in feed["stocks"].values():
            run, last_break = 0, "archive_start"
            for i, row in enumerate(rows[:stop]):
                clean = isinstance(row[0], (int, float))
                if clean:
                    run += 1
                else:
                    run = 0
                    last_break = "+".join(row)
                if not start <= i + 1 <= stop:
                    continue
                if not clean:
                    interruptions[last_break] += 1
                    continue
                eligible["clean_bar"] += 1
                for name, bars in REQUIRED.items():
                    if run >= bars:
                        eligible[name] += 1
                if run < REQUIRED["stock_sma50"]:
                    warmup_attribution[last_break] += 1
        report[fold["name"]] = {
            "readiness": dict(eligible), "interruptions": dict(interruptions),
            "sma50_warmup_after_last_break": dict(warmup_attribution)
        }
    return report


def main():
    feed = json.loads((ROOT / "segmented-walk-forward-feed.json").read_text())
    earlier = json.loads((ROOT / "walk-forward-1000-sar.json").read_text())
    if feed["inputs"] != earlier["inputs"]:
        raise ValueError("source fingerprints differ from the frozen replay")
    source = feed["inputs"]["stocks"]
    archive_path = ROOT / Path(source["name"]).name
    with archive_path.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != source["sha256"]:
            raise ValueError("archive fingerprint mismatch")
    session_index = {row[0]: i for i, row in enumerate(feed["benchmark"])}
    nominal = Counter()
    sectors = {}
    with ZipFile(archive_path) as archive:
        for member in archive.namelist():
            name = Path(member).name.removesuffix(".SR.csv")
            if name not in feed["stocks"]:
                continue
            with archive.open(member) as raw, io.TextIOWrapper(raw, encoding="utf-8-sig", newline="") as text:
                rows = list(csv.DictReader(text))
            sectors[name] = rows[0]["Sector_EN"].strip() or "Unknown"
            for i, row in enumerate(rows):
                if float(row["Stock Splits"]) > 0:
                    nominal[classify_split(rows, i, session_index)] += 1
    if set(sectors) != set(feed["stocks"]):
        raise ValueError("sector metadata coverage mismatch")
    report = {
        "inputs": feed["inputs"], "required_stock_or_benchmark_bars": REQUIRED,
        "folds": analyze_readiness(feed, earlier["folds"]), "nominal_split_evidence": dict(nominal),
        "nominal_limit": "Gap similarity is only a diagnostic; no split factor is applied to historic OHLC.",
        "sectors": sectors, "sector_source": "Current archive labels at 2026-12-06; reporting only.",
        "membership": feed["report"]["membership"]
    }
    with (ROOT / "warmup-and-nominal-audit.json").open("x") as out:
        json.dump(report, out, indent=2)
    print(json.dumps({k: v for k, v in report.items() if k != "sectors"}, indent=2))


if __name__ == "__main__":
    main()
