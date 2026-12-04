import asyncio
import json
import os
import re
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

PORT = int(os.environ.get("PORT", "10000"))
STATE = {
    "status": "starting",
    "provider": "SAHMK",
    "integration": "official-sahmk-mcp",
    "mode": "read_only",
    "trading_enabled": False,
    "started_at": None,
    "finished_at": None,
    "tools_found": [],
    "checks": {},
}
LOCK = threading.Lock()


def _content_text(result):
    chunks = []
    for item in getattr(result, "content", []) or []:
        value = getattr(item, "text", None)
        if isinstance(value, str):
            chunks.append(value)
    return "\n".join(chunks)


def _decode_result(result):
    raw = _content_text(result)
    if not raw:
        return {
            "content_type": "non_text",
            "is_error": bool(getattr(result, "isError", False)),
        }
    try:
        return json.loads(raw)
    except Exception:
        return {"text": raw[:5000]}


def _result_ok(result, decoded):
    """Treat MCP errors and provider errors embedded in text/JSON as failures."""
    if bool(getattr(result, "isError", False)):
        return False

    if isinstance(decoded, dict):
        for key in ("error", "errors", "error_code", "errorCode"):
            value = decoded.get(key)
            if value not in (None, "", [], {}):
                return False
        status_code = decoded.get("status_code", decoded.get("statusCode", decoded.get("http_status")))
        if isinstance(status_code, int) and status_code >= 400:
            return False
        status = decoded.get("status")
        if isinstance(status, str) and status.strip().lower() in {
            "error", "failed", "failure", "unauthorized", "forbidden"
        }:
            return False

    searchable = _content_text(result).lower()
    if re.search(r"\b(401|403|429|5\d{2})\b", searchable):
        return False
    if any(term in searchable for term in (
        "unauthorized", "forbidden", "access denied",
        "requires starter", "requires a starter", "upgrade your plan",
        "subscription required", "permission denied",
    )):
        return False
    return True


def _check(result):
    decoded = _decode_result(result)
    return {"ok": _result_ok(result, decoded), "result": decoded}


async def run_probe():
    from datetime import datetime, timezone

    with LOCK:
        STATE["status"] = "running"
        STATE["started_at"] = datetime.now(timezone.utc).isoformat()

    checks = {}
    try:
        params = StdioServerParameters(
            command="sahmk-mcp",
            args=[],
            env={k: v for k, v in os.environ.items() if k in {
                "PATH", "HOME", "PYTHONPATH", "SAHMK_API_KEY", "SAHMK_BASE_URL"
            }},
        )
        async with stdio_client(params) as (read_stream, write_stream):
            async with ClientSession(read_stream, write_stream) as session:
                print("SAHMK_PROBE_STAGE=initializing_mcp", flush=True)
                await asyncio.wait_for(session.initialize(), timeout=25)
                print("SAHMK_PROBE_STAGE=listing_tools", flush=True)
                listed = await asyncio.wait_for(session.list_tools(), timeout=25)
                tool_names = sorted(tool.name for tool in listed.tools)
                with LOCK:
                    STATE["tools_found"] = tool_names

                required = {"get_market_summary", "get_quote"}
                missing = sorted(required - set(tool_names))
                if missing:
                    raise RuntimeError(
                        "Required read-only MCP tools missing: " + ", ".join(missing)
                    )

                # Explicit allowlist: public market summary and quote reads only.
                summary_started = time.perf_counter()
                print("SAHMK_PROBE_STAGE=tasi_summary", flush=True)
                summary = await asyncio.wait_for(
                    session.call_tool("get_market_summary", {"index": "TASI"}),
                    timeout=30,
                )
                checks["tasi_market_summary"] = _check(summary)
                checks["tasi_market_summary"]["response_time_ms"] = round(
                    (time.perf_counter() - summary_started) * 1000, 1
                )

                # Sequential single-symbol reads only. Keep the sample modest
                # and avoid the plan-restricted bulk endpoint for quote coverage.
                quote_symbols = (
                    ("2222", "aramco_2222"),
                    ("1120", "alrajhi_1120"),
                    ("1180", "alahli_1180"),
                    ("1150", "alinma_1150"),
                    ("2010", "sabic_2010"),
                    ("7010", "stc_7010"),
                    ("1211", "maaden_1211"),
                    ("2280", "almarai_2280"),
                    ("5110", "saudi_electricity_5110"),
                    ("2350", "kayan_2350"),
                )
                for symbol, label in quote_symbols:
                    quote_started = time.perf_counter()
                    print("SAHMK_PROBE_STAGE=quote_" + symbol, flush=True)
                    try:
                        quote = await asyncio.wait_for(
                            session.call_tool("get_quote", {"identifier": symbol}),
                            timeout=30,
                        )
                        checks[label] = _check(quote)
                    except asyncio.TimeoutError:
                        checks[label] = {
                            "ok": False,
                            "error": "request_timeout",
                            "timeout_seconds": 30,
                        }
                    checks[label]["symbol"] = symbol
                    checks[label]["response_time_ms"] = round(
                        (time.perf_counter() - quote_started) * 1000, 1
                    )

                # Bulk quotes were already confirmed as plan-restricted (HTTP 403).
                # Do not repeat a known-denied call on every diagnostic run.

        core_keys = (
            "tasi_market_summary",
            "aramco_2222",
            "alrajhi_1120",
        )
        quote_keys = (
            "aramco_2222", "alrajhi_1120", "alahli_1180", "alinma_1150",
            "sabic_2010", "stc_7010", "maaden_1211", "almarai_2280",
            "saudi_electricity_5110", "kayan_2350",
        )
        core_ok = all(checks.get(key, {}).get("ok", False) for key in core_keys)
        successful_quotes = sum(
            1 for key in quote_keys if checks.get(key, {}).get("ok", False)
        )
        delayed_quotes = []
        quote_latencies = []
        for key in quote_keys:
            item = checks.get(key, {})
            result_data = item.get("result", {})
            if isinstance(result_data, dict) and result_data.get("is_delayed") is True:
                delayed_quotes.append(item.get("symbol", key))
            if isinstance(item.get("response_time_ms"), (int, float)):
                quote_latencies.append({
                    "symbol": item.get("symbol", key),
                    "response_time_ms": item["response_time_ms"],
                })
        slowest_quote = max(
            quote_latencies, key=lambda item: item["response_time_ms"], default=None
        )
        latency_values = [item["response_time_ms"] for item in quote_latencies]
        if core_ok and successful_quotes == len(quote_keys):
            status = "passed"
        elif core_ok:
            status = "partial"
        else:
            status = "failed"

        report = {
            "status": status,
            "core_checks_ok": core_ok,
            "quote_symbols_tested": list(quote_keys),
            "successful_single_quotes": successful_quotes,
            "total_single_quotes": len(quote_keys),
            "single_quote_latency_ms": {
                "average": round(sum(latency_values) / len(latency_values), 1) if latency_values else None,
                "slowest": slowest_quote,
            },
            "data_quality": {
                "provider_delayed_quotes": delayed_quotes,
                "delayed_quote_count": len(delayed_quotes),
                "intraday_eligible": successful_quotes == len(quote_keys) and not delayed_quotes,
            },
            "bulk_quotes_capability": {
                "status": "blocked_by_plan",
                "last_observed_http_status": 403,
                "reason": "Bulk quotes requires Starter plan or higher",
                "retested_this_run": False,
            },
            "provider": "SAHMK",
            "integration": "official-sahmk-mcp",
            "mode": "read_only",
            "trading_enabled": False,
            "checks": checks,
        }
        print(
            "SAHMK_MCP_READONLY_REPORT="
            + json.dumps(report, ensure_ascii=False, default=str),
            flush=True,
        )
        with LOCK:
            STATE.update(report)
    except Exception as exc:
        report = {
            "status": "failed",
            "core_checks_ok": False,
            "provider": "SAHMK",
            "integration": "official-sahmk-mcp",
            "mode": "read_only",
            "trading_enabled": False,
            "error_type": type(exc).__name__,
            "error": str(exc)[:500],
            "checks": checks,
        }
        print(
            "SAHMK_MCP_READONLY_REPORT="
            + json.dumps(report, ensure_ascii=False, default=str),
            flush=True,
        )
        with LOCK:
            STATE.update(report)
    finally:
        with LOCK:
            STATE["finished_at"] = datetime.now(timezone.utc).isoformat()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/health":
            self.send_error(404)
            return
        with LOCK:
            payload = json.dumps(STATE, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def log_message(self, fmt, *args):
        print("HTTP " + (fmt % args), flush=True)


if __name__ == "__main__":
    threading.Thread(target=lambda: asyncio.run(run_probe()), daemon=True).start()
    server = ThreadingHTTPServer(("0.0.0.0", PORT), Handler)
    print(
        "Read-only SAHMK MCP diagnostic listener ready on port " + str(PORT),
        flush=True,
    )
    server.serve_forever()
