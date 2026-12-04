import json
import os
import threading
import time
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

PORT = int(os.environ.get("PORT", "10000"))
BASE = "https://api-sandbox.argaam.com/api/v1.1"
STATE = {
    "status": "starting",
    "provider": "ARGAAM_SANDBOX",
    "mode": "read_only",
    "trading_enabled": False,
    "started_at": None,
    "finished_at": None,
    "checks": {},
}
LOCK = threading.Lock()


def _interesting_fields(value, output=None, depth=0):
    if output is None:
        output = {}
    if depth > 4 or len(output) >= 30:
        return output
    wanted = {
        "symbol", "stockSymbol", "name", "price", "lastPrice", "close",
        "previousClose", "change", "changePercent", "volume", "value",
        "timestamp", "updatedAt", "updated_at", "date", "isDelayed",
        "is_delayed", "delay", "currency", "marketId", "period",
    }
    if isinstance(value, dict):
        for key, item in value.items():
            if key in wanted and isinstance(item, (str, int, float, bool)):
                output[key] = item
            elif isinstance(item, (dict, list)):
                _interesting_fields(item, output, depth + 1)
            if len(output) >= 30:
                break
    elif isinstance(value, list):
        for item in value[:3]:
            _interesting_fields(item, output, depth + 1)
            if len(output) >= 30:
                break
    return output


def _request(label, path, api_key, product):
    if not api_key:
        return {"ok": False, "status": None, "error": "credential_not_configured"}
    url = BASE + path
    req = Request(url, headers={"apikey": api_key, "Accept": "application/json"}, method="GET")
    started = time.perf_counter()
    try:
        with urlopen(req, timeout=15) as response:
            raw = response.read()
            status = response.status
            request_id = response.headers.get("x-request-id")
        elapsed = round((time.perf_counter() - started) * 1000, 1)
        try:
            payload = json.loads(raw.decode("utf-8")) if raw else {}
        except Exception:
            return {
                "ok": False, "status": status, "response_time_ms": elapsed,
                "error": "invalid_json", "product": product,
            }
        return {
            "ok": 200 <= status < 300,
            "status": status,
            "response_time_ms": elapsed,
            "request_id": request_id,
            "product": product,
            "fields": _interesting_fields(payload),
            "response_type": type(payload).__name__,
            "item_count": len(payload) if isinstance(payload, list) else None,
        }
    except HTTPError as exc:
        elapsed = round((time.perf_counter() - started) * 1000, 1)
        request_id = exc.headers.get("x-request-id") if exc.headers else None
        return {
            "ok": False, "status": exc.code, "response_time_ms": elapsed,
            "request_id": request_id, "product": product,
            "error": "provider_http_error",
        }
    except (URLError, TimeoutError) as exc:
        elapsed = round((time.perf_counter() - started) * 1000, 1)
        return {
            "ok": False, "status": None, "response_time_ms": elapsed,
            "product": product, "error": type(exc).__name__,
        }


def run_probe():
    now = datetime.now(timezone.utc).isoformat()
    with LOCK:
        STATE["status"] = "running"
        STATE["started_at"] = now

    checks = {
        "market_summary": _request(
            "market_summary", "/markets/1/data", os.environ.get("ARGAAM_API_KEY"), "market_data"
        ),
        "quote_2222": _request(
            "quote_2222", "/companies/2222/price?marketId=1", os.environ.get("ARGAAM_API_KEY"), "market_data"
        ),
        "quote_1120": _request(
            "quote_1120", "/companies/1120/price?marketId=1", os.environ.get("ARGAAM_API_KEY"), "market_data"
        ),
        "intraday_2222": _request(
            "intraday_2222", "/companies/2222/price/intraday?marketId=1",
            os.environ.get("ARGAAM_API_KEY"), "market_data"
        ),
        "fundamentals_2222": _request(
            "fundamentals_2222",
            "/companies/2222/financials?marketId=1&period=quarterly",
            os.environ.get("ARGAAM_FUNDAMENTALS_API_KEY"), "fundamentals"
        ),
    }
    market_core = all(checks[k].get("ok", False) for k in (
        "market_summary", "quote_2222", "quote_1120"
    ))
    fundamentals_ok = checks["fundamentals_2222"].get("ok", False)
    intraday_ok = checks["intraday_2222"].get("ok", False)
    status = "passed" if market_core else ("partial" if any(x.get("ok") for x in checks.values()) else "failed")
    report = {
        "status": status,
        "market_data_core_ok": market_core,
        "intraday_endpoint_ok": intraday_ok,
        "fundamentals_endpoint_ok": fundamentals_ok,
        "provider": "ARGAAM_SANDBOX",
        "base_url": BASE,
        "mode": "read_only",
        "trading_enabled": False,
        "checks": checks,
    }
    print("ARGAAM_READONLY_REPORT=" + json.dumps(report, ensure_ascii=False), flush=True)
    with LOCK:
        STATE.update(report)
        STATE["finished_at"] = datetime.now(timezone.utc).isoformat()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/health":
            self.send_error(404)
            return
        with LOCK:
            payload = json.dumps(STATE, ensure_ascii=False).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, fmt, *args):
        print("HTTP " + (fmt % args), flush=True)


if __name__ == "__main__":
    threading.Thread(target=run_probe, daemon=True).start()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print("Read-only Argaam Sandbox diagnostic listener ready on port " + str(PORT), flush=True)
    server.serve_forever()
