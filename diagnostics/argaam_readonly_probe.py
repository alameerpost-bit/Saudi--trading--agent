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
STATE = {"status": "starting", "provider": "ARGAAM_SANDBOX", "mode": "read_only", "trading_enabled": False, "started_at": None, "finished_at": None, "checks": {}}
LOCK = threading.Lock()


def market_rows(payload):
    root = payload.get("data", payload) if isinstance(payload, dict) else payload
    if isinstance(root, dict):
        for key in ("markets", "items", "results", "data"):
            if isinstance(root.get(key), list):
                root = root[key]
                break
    if not isinstance(root, list):
        return []
    return [{
        "id": x.get("marketId", x.get("id", x.get("marketID"))),
        "name": x.get("name", x.get("marketName", x.get("title"))),
        "code": x.get("code", x.get("marketCode")),
        "country": x.get("country", x.get("countryName")),
    } for x in root[:50] if isinstance(x, dict)]


def fields(value, out=None, depth=0):
    if out is None: out = {}
    if depth > 5 or len(out) >= 40: return out
    wanted = {"symbol","stockSymbol","name","companyName","companyId","marketId","marketID","marketName","price","lastPrice","close","previousClose","change","changePercent","volume","value","timestamp","updatedAt","updated_at","date","isDelayed","is_delayed","delay","currency","period"}
    if isinstance(value, dict):
        for key, item in value.items():
            if key in wanted and isinstance(item, (str,int,float,bool)): out[key] = item
            elif isinstance(item,(dict,list)): fields(item,out,depth+1)
            if len(out) >= 40: break
    elif isinstance(value,list):
        for item in value[:5]:
            fields(item,out,depth+1)
            if len(out) >= 40: break
    return out


def request(path, key, product="market_data"):
    if not key: return {"ok":False,"status":None,"error":"credential_not_configured"}
    req = Request(BASE+path, headers={"apikey":key,"Accept":"application/json"}, method="GET")
    started = time.perf_counter()
    try:
        with urlopen(req,timeout=15) as response:
            raw=response.read(); status=response.status; request_id=response.headers.get("x-request-id")
        elapsed=round((time.perf_counter()-started)*1000,1)
        try: payload=json.loads(raw.decode("utf-8")) if raw else {}
        except Exception: return {"ok":False,"status":status,"response_time_ms":elapsed,"error":"invalid_json","product":product}
        result={"ok":200<=status<300,"status":status,"response_time_ms":elapsed,"request_id":request_id,"product":product,"response_type":type(payload).__name__,"fields":fields(payload)}
        if path=="/markets": result["markets"]=market_rows(payload)
        return result
    except HTTPError as exc:
        return {"ok":False,"status":exc.code,"response_time_ms":round((time.perf_counter()-started)*1000,1),"request_id":exc.headers.get("x-request-id") if exc.headers else None,"product":product,"error":"provider_http_error"}
    except (URLError,TimeoutError) as exc:
        return {"ok":False,"status":None,"response_time_ms":round((time.perf_counter()-started)*1000,1),"product":product,"error":type(exc).__name__}


def run_probe():
    key=os.environ.get("ARGAAM_API_KEY")
    with LOCK:
        STATE["status"]="running"; STATE["started_at"]=datetime.now(timezone.utc).isoformat()
    checks={
        "market_catalogue":request("/markets",key),
        "market_3_summary":request("/markets/3/data",key),
        "market_1_comparison":request("/markets/1/data",key),
        "company_2222_market_3":request("/companies/by-symbol/2222?marketId=3",key),
        "quote_2222_market_3":request("/companies/2222/price?marketId=3",key),
        "company_2222_market_1":request("/companies/by-symbol/2222?marketId=1",key),
        "quote_2222_market_1":request("/companies/2222/price?marketId=1",key),
        "fundamentals_2222_market_3":request("/companies/2222/financials?marketId=3&period=annual",key,"fundamentals"),
    }
    report={
        "status":"passed" if checks["market_catalogue"].get("ok") and checks["company_2222_market_3"].get("ok") else "partial",
        "provider":"ARGAAM_SANDBOX","base_url":BASE,"credential_mode":"single_shared_ARGAAM_API_KEY",
        "market_id_3_company_2222_resolved":checks["company_2222_market_3"].get("ok",False),
        "market_id_3_quote_ok":checks["quote_2222_market_3"].get("ok",False),
        "market_id_3_fundamentals_ok":checks["fundamentals_2222_market_3"].get("ok",False),
        "mode":"read_only","trading_enabled":False,"checks":checks}
    print("ARGAAM_READONLY_REPORT="+json.dumps(report,ensure_ascii=False),flush=True)
    with LOCK:
        STATE.update(report); STATE["finished_at"]=datetime.now(timezone.utc).isoformat()


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path!="/health": self.send_error(404); return
        with LOCK: payload=json.dumps(STATE,ensure_ascii=False).encode("utf-8")
        self.send_response(200); self.send_header("Content-Type","application/json; charset=utf-8"); self.send_header("Cache-Control","no-store"); self.send_header("Content-Length",str(len(payload))); self.end_headers(); self.wfile.write(payload)
    def log_message(self,fmt,*args): print("HTTP "+(fmt%args),flush=True)


if __name__=="__main__":
    threading.Thread(target=run_probe,daemon=True).start()
    server=ThreadingHTTPServer(("0.0.0.0",PORT),Handler)
    print("Read-only Argaam Sandbox diagnostic listener ready on port "+str(PORT),flush=True)
    server.serve_forever()
