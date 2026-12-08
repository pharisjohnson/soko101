#!/usr/bin/env python3
"""Fetch the full NSE (Nairobi Securities Exchange) board + market stats.

Source: the exchange's own widget API (same feed that powers nse.co.ke).
Writes:
  data/latest.json          - cleaned full-board snapshot + indices + status
  data/history/<date>.json  - snapshot per day (last run of the day = close)
  data/history/index.json   - sorted list of available history dates

Stdlib only. Exit 1 on fetch failure so callers keep last-known-good data.
"""
import json
import re
import sys
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
HIST = DATA / "history"

TICKER_URL = "https://nsenairobi.nse.co.ke/nseticker/api/v1/ticker"
TICKER_BODY = json.dumps({"nopage": "true", "isinno": "KE3000009674"}).encode()
HOME_URL = "https://www.nse.co.ke/"

HEADERS = {
    "Content-Type": "application/json",
    "Accept": "application/json",
    # The exchange API rejects requests whose Origin is not its own site.
    "Origin": "https://www.nse.co.ke",
    "Referer": "https://www.nse.co.ke/",
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
}


def http(url, body=None, timeout=30):
    req = urllib.request.Request(url, data=body, headers=HEADERS,
                                 method="POST" if body else "GET")
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read().decode("utf-8", "replace")


def fetch_board():
    raw = json.loads(http(TICKER_URL, TICKER_BODY))
    msg = raw.get("message") or []
    snap = (msg[0] or {}).get("snapshot") if len(msg) > 0 else None
    status = ((msg[1] or {}).get("updated_at") if len(msg) > 1 else None) or {}
    if not snap:
        raise RuntimeError("empty snapshot from NSE feed")
    return snap, status


def clean(snap):
    """Dedupe rows per issuer; prefer priced rows with real volume.

    The raw feed repeats some issuers (stale lines, zero-volume ghosts,
    suspended shells). One row per ticker survives.
    """
    best = {}
    for s in snap:
        # sanitize: tickers are rendered into HTML downstream — allow a safe
        # character set only (exchange codes are A-Z, digits, dot, dash).
        t = re.sub(r"[^A-Z0-9.\-]", "", (s.get("issuer") or "").strip().upper())
        if not t:
            continue
        price = s.get("price")
        vol = s.get("volume") or 0
        score = (1 if price is not None else 0, vol, s.get("turnover") or 0)
        if t not in best or score > best[t][0]:
            best[t] = (score, s)
    quotes = []
    for t, (_, s) in sorted(best.items()):
        def num(k, nd=2):
            v = s.get(k)
            return round(v, nd) if isinstance(v, (int, float)) else None
        quotes.append({
            "ticker": t,
            "price": num("price"),
            "prev": num("prev_price"),
            "chg_pct": num("change"),
            "open": num("today_open"),
            "high": num("today_high"),
            "low": num("today_low"),
            "vol": int(s.get("volume") or 0),
            "turnover": round(s.get("turnover") or 0, 2),
        })
    return quotes


def fetch_indices():
    """Best-effort scrape of index values from the NSE homepage."""
    try:
        html = http(HOME_URL)
    except Exception as e:  # noqa: BLE001
        print(f"warn: homepage scrape failed: {e}", file=sys.stderr)
        return None
    pat = re.compile(
        r"<h3>([^<]+)</h3>\s*</div>\s*<div[^>]*stat_figures[^>]*>\s*"
        r"<p>\s*([\d,]+\.\d+|[\d,]+)\s*<span[^>]*>\s*(-?[\d,]+\.\d+|-?[\d,]+)",
        re.S)
    out = {}
    for name, val, chg in pat.findall(html):
        try:
            out[name.strip().upper()] = {
                "value": float(val.replace(",", "")),
                "change": float(chg.replace(",", "")),
            }
        except ValueError:
            continue
    keys = {
        "nasi": "NSE ALL SHARE INDEX",
        "nse20": "NSE 20 SHARE INDEX",
        "nse25": "NSE 25 SHARE INDEX",
        "shares_traded": "TOTAL SHARE TRADED",
        "equity_turnover": "EQUITY TURNOVER",
    }
    res = {}
    for short, label in keys.items():
        if label in out:
            res[short] = out[label]
    return res or None


def main():
    snap, status = fetch_board()
    quotes = clean(snap)
    indices = fetch_indices()
    now = datetime.now(timezone.utc)

    payload = {
        "as_of": {
            "date": status.get("date"),
            "time": status.get("time"),
            "market_status": status.get("market_status", "unknown"),
        },
        "fetched_utc": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "indices": indices,
        "quotes": quotes,
    }

    DATA.mkdir(parents=True, exist_ok=True)
    HIST.mkdir(parents=True, exist_ok=True)

    # skip rewrite when nothing material changed (keeps git history quiet;
    # fetched_utc only advances when the board/status/indices actually move)
    latest_path = DATA / "latest.json"
    changed = True
    if latest_path.exists():
        try:
            old = json.loads(latest_path.read_text())
            changed = (old.get("quotes") != quotes or old.get("as_of") != payload["as_of"]
                       or old.get("indices") != indices)
        except (ValueError, OSError):
            changed = True

    day = now.astimezone(timezone(timedelta(hours=3))).strftime("%Y-%m-%d")
    if changed:
        latest_path.write_text(json.dumps(payload, separators=(",", ":")))
    (HIST / f"{day}.json").write_text(
        json.dumps({"date": day, "quotes": quotes}, separators=(",", ":")))

    # history index + prune (keep ~400 days)
    dates = sorted(p.stem for p in HIST.glob("*.json") if p.stem != "index")
    (HIST / "index.json").write_text(json.dumps(dates, separators=(",", ":")))
    cutoff = now.astimezone(timezone(timedelta(hours=3))) - timedelta(days=400)
    for p in HIST.glob("*.json"):
        if p.stem == "index":
            continue
        try:
            d = datetime.strptime(p.stem, "%Y-%m-%d").replace(tzinfo=timezone.utc)
        except ValueError:
            continue
        if d < cutoff.astimezone(timezone.utc):
            p.unlink()

    traded = sum(q["vol"] for q in quotes)
    up = sum(1 for q in quotes if (q["chg_pct"] or 0) > 0)
    down = sum(1 for q in quotes if (q["chg_pct"] or 0) < 0)
    print(f"ok: {len(quotes)} tickers, status={payload['as_of']['market_status']}, "
          f"as_of={payload['as_of']['date']} {payload['as_of']['time']}, "
          f"up={up} down={down}, volume={traded:,}")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as e:  # noqa: BLE001
        print(f"error: NSE fetch failed, keeping last-known-good data: {e}",
              file=sys.stderr)
        sys.exit(1)
