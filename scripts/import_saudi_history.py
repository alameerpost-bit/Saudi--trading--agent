#!/usr/bin/env python3
"""Import an existing Yahoo Tadawul ZIP and TASI CSV into a local SQLite snapshot."""

import argparse
from contextlib import closing
import csv
from datetime import date, datetime
import hashlib
import io
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import sqlite3
import sys
import tempfile
from zipfile import BadZipFile, ZipFile

PRICE_FIELDS = ("open", "high", "low", "close")
BENCHMARK = "TASI"
BENCHMARK_LABELS = {"TASI", "^TASI", "TASI.SR", "^TASI.SR"}
LIMIT_UNCOMPRESSED = 300 * 1024 * 1024
COLUMN_ALIASES = {
    "date": "session", "datetime": "session", "timestamp": "session",
    "tradingdate": "session",
    "symbol": "symbol", "ticker": "symbol", "adjclose": "adjusted_close",
    "adjustedclose": "adjusted_close",
}
SCHEMA = """
CREATE TABLE bars (
    symbol TEXT NOT NULL,
    session TEXT NOT NULL,
    open REAL NOT NULL, high REAL NOT NULL, low REAL NOT NULL, close REAL NOT NULL,
    adjusted_close REAL, volume INTEGER,
    PRIMARY KEY (symbol, session)
) WITHOUT ROWID;
CREATE TABLE manifest (id INTEGER PRIMARY KEY CHECK (id = 1), report TEXT NOT NULL);
"""


def column(value):
    name = re.sub(r"[^a-z0-9]", "", value.casefold())
    return COLUMN_ALIASES.get(name, name)


def stock_symbol(value):
    match = re.fullmatch(r"(\d{4,5})(?:\.SR)?", value.strip().upper())
    if not match:
        raise ValueError(f"invalid Tadawul Yahoo symbol {value!r}")
    return match[1]


def filename_symbol(name):
    stem = PurePosixPath(name).stem.upper()
    match = re.match(r"(\d{4,5})(?:\.SR)?(?=$|[_ -])", stem)
    return match[1] if match else None


def session_date(value):
    value = value.strip()
    if re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        session = date.fromisoformat(value)
    elif re.match(r"^\d{4}-\d{2}-\d{2}[T ]", value):
        # Daily exports label the exchange date, even when the label includes a time.
        session = datetime.fromisoformat(value.replace("Z", "+00:00")).date()
    else:
        raise ValueError(f"expected ISO session date, got {value!r}")
    if session.weekday() in (4, 5):
        raise ValueError(f"Friday/Saturday session: {session}")
    return session.isoformat()


def positive(value, field, optional=False):
    if not value.strip() and optional:
        return None
    number = float(value)
    if not math.isfinite(number) or number <= 0:
        raise ValueError(f"invalid {field}")
    return number


def row_volume(value, benchmark):
    if not value.strip() and benchmark:
        return None
    number = float(value)
    if not math.isfinite(number) or not number.is_integer() or not 0 <= number < 2**63:
        raise ValueError("volume must be a nonnegative integer")
    return int(number)


def bar(row, session, label, benchmark, inferred):
    if benchmark:
        if label and label.strip().upper() not in BENCHMARK_LABELS:
            raise ValueError(f"unexpected TASI label {label!r}")
        symbol = BENCHMARK
    else:
        symbol = stock_symbol(label) if label else inferred
        if not symbol:
            raise ValueError("stock symbol is required in a column or member filename")
        if inferred and inferred != symbol:
            raise ValueError(f"row symbol {symbol} does not match filename symbol {inferred}")
    opening, high, low, closing = (positive(row[field], field) for field in PRICE_FIELDS)
    if low > min(opening, closing) or high < max(opening, closing):
        raise ValueError("inconsistent OHLC bounds")
    return (symbol, session_date(session), opening, high, low, closing,
            positive(row.get("adjusted_close", ""), "adjusted_close", optional=True),
            row_volume(row.get("volume", ""), benchmark))


def require_fields(fields, benchmark):
    required = set(PRICE_FIELDS)
    if not benchmark:
        required.add("volume")
    missing = required.difference(fields)
    if missing:
        raise ValueError("missing columns " + ", ".join(sorted(missing)))


def csv_bars(stream, name, benchmark=False):
    reader = csv.reader(stream, strict=True)
    first = next(reader, [])
    inferred = None if benchmark else filename_symbol(name)
    if not first:
        raise ValueError("empty CSV")
    keys = [column(value) for value in first]
    if "session" not in keys and first[0].strip().casefold() in {"price", "ticker"}:
        second = next(reader, [])
        marker = next(reader, [])
        if len(second) != len(first) or not marker or column(marker[0]) != "session" or any(marker[1:]):
            raise ValueError("unsupported Yahoo two-row header")
        prices, tickers = (first, second) if first[0].strip().casefold() == "price" else (second, first)
        groups = {}
        for index, (key, ticker) in enumerate(zip(prices[1:], tickers[1:]), start=1):
            fields = groups.setdefault(ticker, {})
            key = column(key)
            if key in fields:
                raise ValueError(f"duplicate {key} column for {ticker!r}")
            fields[key] = index
        if not groups or (benchmark and len(groups) != 1):
            raise ValueError("invalid Yahoo ticker header")
        for fields in groups.values():
            require_fields(fields, benchmark)
        for values in reader:
            if not values or not any(values):
                continue
            if len(values) != len(first):
                raise ValueError(f"line {reader.line_num}: wrong column count")
            for label, fields in groups.items():
                row = {key: values[index] for key, index in fields.items()}
                if any(row.get(field, "").strip() for field in PRICE_FIELDS):
                    try:
                        yield reader.line_num, bar(row, values[0], label, benchmark, inferred)
                    except ValueError as error:
                        raise ValueError(f"line {reader.line_num}: {error}") from error
                elif any(value.strip() for value in row.values()):
                    raise ValueError(f"line {reader.line_num}: nonempty row without prices")
        return

    require_fields(keys, benchmark)
    if len(set(keys)) != len(keys) or "session" not in keys:
        raise ValueError("CSV must have unique headings and a date column")
    for values in reader:
        if not values or not any(values):
            continue
        if len(values) != len(keys):
            raise ValueError(f"line {reader.line_num}: wrong column count")
        row = dict(zip(keys, values))
        try:
            yield reader.line_num, bar(row, row["session"], row.get("symbol"), benchmark, inferred)
        except ValueError as error:
            raise ValueError(f"line {reader.line_num}: {error}") from error


def ingest(db, stream, name, benchmark=False):
    count = 0
    try:
        for line, row in csv_bars(stream, name, benchmark):
            try:
                db.execute("INSERT INTO bars VALUES (?, ?, ?, ?, ?, ?, ?, ?)", row)
            except sqlite3.IntegrityError as error:
                raise ValueError(f"line {line}: duplicate {row[0]} session {row[1]}") from error
            count += 1
        if count == 0:
            raise ValueError("no OHLCV records")
    except (csv.Error, ValueError) as error:
        raise ValueError(f"{name}: {error}") from error
    return count


def fingerprint(path):
    with path.open("rb") as stream:
        sha256 = hashlib.file_digest(stream, "sha256").hexdigest()
    return {"name": path.name, "bytes": path.stat().st_size, "sha256": sha256}


def coverage(db):
    result = {}
    for symbol, rows, first, last, adjusted in db.execute("""
        SELECT symbol, count(*), min(session), max(session), count(adjusted_close)
        FROM bars GROUP BY symbol ORDER BY symbol
    """):
        result[symbol] = {"rows": rows, "first": first, "last": last, "adjusted_close_rows": adjusted}
        if symbol == BENCHMARK:
            continue
        unmatched = db.execute("""
            SELECT count(*) FROM bars s WHERE s.symbol = ? AND NOT EXISTS (
                SELECT 1 FROM bars t WHERE t.symbol = 'TASI' AND t.session = s.session
            )
        """, (symbol,)).fetchone()[0]
        missing = db.execute("""
            SELECT count(*) FROM bars t WHERE t.symbol = 'TASI' AND t.session BETWEEN ? AND ?
            AND NOT EXISTS (SELECT 1 FROM bars s WHERE s.symbol = ? AND s.session = t.session)
        """, (first, last, symbol)).fetchone()[0]
        result[symbol].update(sessions_without_tasi=unmatched, tasi_sessions_missing_within_series=missing)
    return result


def import_history(stocks_zip, tasi_csv, output, selected_members=()):
    if output.exists():
        raise FileExistsError(f"output already exists: {output}")
    inputs = {"stocks": fingerprint(stocks_zip), "tasi": fingerprint(tasi_csv)}
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".history-import-", dir=output.parent) as tmp:
        snapshot = Path(tmp) / "history.sqlite"
        with closing(sqlite3.connect(snapshot)) as db, db:
            db.executescript(SCHEMA)
            with tasi_csv.open(encoding="utf-8-sig", newline="") as stream:
                ingest(db, stream, tasi_csv.name, benchmark=True)
            with ZipFile(stocks_zip) as archive:
                members = [entry for entry in archive.infolist()
                           if not entry.is_dir() and entry.filename.lower().endswith(".csv")
                           and "__MACOSX" not in PurePosixPath(entry.filename).parts
                           and not PurePosixPath(entry.filename).name.startswith("._")]
                if selected_members:
                    members = [entry for entry in members if entry.filename in selected_members]
                    if {entry.filename for entry in members} != set(selected_members):
                        raise ValueError("one or more --stock-member paths were not found in the ZIP")
                names = [entry.filename for entry in members]
                if not names or len(set(names)) != len(names) or len(names) > 5000:
                    raise ValueError("expected a ZIP with distinct CSV members")
                if sum(entry.file_size for entry in members) > LIMIT_UNCOMPRESSED:
                    raise ValueError("selected CSV members exceed the 300 MiB uncompressed limit")
                for entry in members:
                    with archive.open(entry) as raw, io.TextIOWrapper(raw, encoding="utf-8-sig", newline="") as stream:
                        ingest(db, stream, entry.filename)
            by_symbol = coverage(db)
            if inputs != {"stocks": fingerprint(stocks_zip), "tasi": fingerprint(tasi_csv)}:
                raise ValueError("an input changed during import")
            report = {
                "schema_version": 1,
                "provenance": "LOCAL_YAHOO_TADAWUL_ARCHIVE_AND_USER_TASI_CSV",
                "inputs": inputs, "stock_members": names, "stock_symbols": len(by_symbol) - 1,
                "stock_rows": sum(item["rows"] for key, item in by_symbol.items() if key != BENCHMARK),
                "calendar": "Friday/Saturday rejected; other sessions compared with supplied TASI",
                "coverage": by_symbol,
                "price_adjustment": "as exported; adjusted close retained if present; OHLC adjustment and distributions unverified",
                "performance_validated": False,
            }
            db.execute("INSERT INTO manifest VALUES (1, ?)", (json.dumps(report, sort_keys=True),))
            if db.execute("PRAGMA quick_check").fetchone() != ("ok",):
                raise ValueError("SQLite integrity check failed")
        # Atomic same-filesystem publication. An existing snapshot cannot be overwritten.
        snapshot.chmod(0o600)
        os.link(snapshot, output)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--stocks-zip", required=True, type=Path)
    parser.add_argument("--tasi-csv", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--stock-member", action="append", default=[], help="explicit CSV member; repeat to select multiple")
    args = parser.parse_args()
    try:
        report = import_history(args.stocks_zip, args.tasi_csv, args.output, args.stock_member)
    except (OSError, BadZipFile, ValueError, RuntimeError, sqlite3.Error) as error:
        parser.exit(1, f"Import failed: {error}\n")
    print(json.dumps(report, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
