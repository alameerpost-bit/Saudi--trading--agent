from contextlib import closing
import hashlib
import json
from pathlib import Path
import sqlite3
from tempfile import TemporaryDirectory
import unittest
from zipfile import ZipFile

from scripts.import_saudi_history import import_history


class HistoryImportTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.stocks = root / "stocks.zip"
        self.tasi = root / "tasi.csv"
        self.output = root / "bars.sqlite"
        self.tasi.write_text(
            "Date,Open,High,Low,Close\n"
            "2026-09-06,100,105,99,103\n"
            "2026-09-07,103,105,102,104\n"
            "2026-09-08,104,106,102,104\n", encoding="utf-8"
        )

    def make_stocks(self, members):
        with ZipFile(self.stocks, "w") as archive:
            for name, data in members.items():
                archive.writestr(name, data)

    def run_import(self, *members):
        return import_history(self.stocks, self.tasi, self.output, members)

    def test_imports_long_per_symbol_and_yahoo_wide_and_reports_alignment(self):
        self.make_stocks({
            "daily.csv": "Ticker,Date,Open,High,Low,Close,Adj Close,Volume\n"
                         "2222.SR,2026-09-06,10,12,9,11,10.8,40\n"
                         "2222.SR,2026-09-08,11,12,9,11,10.8,50\n",
            "nested/1120.SR_history.csv": "Date,Open,High,Low,Close,Volume\n"
                                          "2026-09-09,12,13,11,12,55\n",
            "wide.csv": "Price,Open,High,Low,Close,Volume,Open,High,Low,Close,Volume\n"
                        "Ticker,2010.SR,2010.SR,2010.SR,2010.SR,2010.SR,7010.SR,7010.SR,7010.SR,7010.SR,7010.SR\n"
                        "Date,,,,,,,,,,\n"
                        "2026-09-06,10,12,9,11,40,,,,,\n"
                        "2026-09-07,10,12,9,11,44,13,14,12,13,90\n"
        })
        report = self.run_import()
        self.assertEqual((report["stock_symbols"], report["stock_rows"]), (4, 6))
        self.assertEqual(report["coverage"]["2222"]["tasi_sessions_missing_within_series"], 1)
        self.assertEqual(report["coverage"]["1120"]["sessions_without_tasi"], 1)
        self.assertEqual(report["coverage"]["2222"]["adjusted_close_rows"], 2)
        self.assertEqual(report["inputs"]["stocks"]["sha256"], hashlib.sha256(self.stocks.read_bytes()).hexdigest())
        self.assertFalse(report["performance_validated"])
        with closing(sqlite3.connect(self.output)) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM bars").fetchone(), (9,))
            self.assertEqual(json.loads(db.execute("SELECT report FROM manifest WHERE id = 1").fetchone()[0]), report)
            self.assertEqual(db.execute("SELECT DISTINCT volume FROM bars WHERE symbol='TASI'").fetchone(), (None,))
        previous = self.output.read_bytes()
        with self.assertRaisesRegex(FileExistsError, "already exists"):
            self.run_import()
        self.assertEqual(self.output.read_bytes(), previous)

    def test_duplicate_or_invalid_rows_leave_no_snapshot(self):
        header = "Date,Open,High,Low,Close,Volume\n"
        valid = "2026-09-06,10,12,9,11,40\n"
        for rows, error in (
            (valid * 2, "duplicate"),
            ("2026-09-06,10,10,9,11,40\n", "OHLC"),
            ("2026-09-05,10,12,9,11,40\n", "Friday/Saturday"),
            ("2026-02-30,10,12,9,11,40\n", "day"),
            ("2026-09-06,10,Infinity,9,11,40\n", "invalid high"),
        ):
            with self.subTest(error=error):
                self.make_stocks({"2222.SR.csv": header + rows})
                with self.assertRaisesRegex(ValueError, error):
                    self.run_import()
                self.assertFalse(self.output.exists())

    def test_member_selection_is_explicit_and_market_labels_are_checked(self):
        self.make_stocks({
            "prices.csv": "Ticker,Date,Open,High,Low,Close,Volume\n2222.SR,2026-09-06,10,12,9,11,40\n",
            "metadata.csv": "Description,Value\nMarket,Tadawul\n",
            "other.csv": "Ticker,Date,Open,High,Low,Close,Volume\nAAPL,2026-09-06,10,12,9,11,40\n",
        })
        with self.assertRaisesRegex(ValueError, "not found"):
            self.run_import("missing.csv")
        with self.assertRaisesRegex(ValueError, "invalid Tadawul"):
            self.run_import("other.csv")
        self.assertFalse(self.output.exists())
        self.assertEqual(self.run_import("prices.csv")["stock_rows"], 1)


if __name__ == "__main__":
    unittest.main()
