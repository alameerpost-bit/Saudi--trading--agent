import asyncio
import json
import os
import threading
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
        return {"content_type": "non_text", "is_error": bool(getattr(result, "isError", False))}
    try:
        return json.loads(raw)
    except Exception:
        return {"text": raw[:5000]}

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
                await session.initialize()
                listed = await session.list_tools()
                tool_names = sorted(tool.name for tool in listed.tools)
                with LOCK:
                    STATE["tools_found"] = tool_names

                required = {"get_market_summary", "get_quotes"}
                missing = sorted(required - set(tool_names))
                if missing:
                    raise RuntimeError("Required read-only MCP tools missing: " + ", ".join(missing))

                # Explicit allowlist: only public market summary and quotes are invoked.
                summary = await session.call_tool("get_market_summary", {"index": "TASI"})
                checks["tasi_market_summary"] = {
                    "ok": not bool(getattr(summary, "isError", False)),
                    "result": _decode_result(summary),
                }

                quotes = await session.call_tool(
                    "get_quotes", {"identifiers": ["2222", "1120"]}
                )
                checks["quotes_2222_1120"] = {
                    "ok": not bool(getattr(quotes, "isError", False)),
                    "result": _decode_result(quotes),
                }

        passed = all(item["ok"] for item in checks.values())
        status = "passed" if passed else "failed"
        report = {
            "status": status,
            "provider": "SAHMK",
            "integration": "official-sahmk-mcp",
            "mode": "read_only",
            "trading_enabled": False,
            "checks": checks,
        }
        print("SAHMK_MCP_READONLY_REPORT=" + json.dumps(report, ensure_ascii=False, default=str), flush=True)
        with LOCK:
            STATE.update(report)
    except Exception as exc:
        report = {
            "status": "failed",
            "provider": "SAHMK",
            "integration": "official-sahmk-mcp",
            "mode": "read_only",
            "trading_enabled": False,
            "error_type": type(exc).__name__,
            "error": str(exc)[:500],
            "checks": checks,
        }
        print("SAHMK_MCP_READONLY_REPORT=" + json.dumps(report, ensure_ascii=False, default=str), flush=True)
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
    print("Read-only SAHMK MCP diagnostic listener ready on port " + str(PORT), flush=True)
    server.serve_forever()
