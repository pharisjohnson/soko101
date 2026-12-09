// Soko 101 — live NSE board proxy (Cloudflare Pages Function).
// GET /api/board → same payload shape as data/latest.json:
//   { as_of: {date,time,market_status}, fetched_utc, indices, quotes[] }
// The NSE widget API is origin-locked to nse.co.ke, which browsers on other
// domains can't fake — but Workers can set the Origin header server-side.
// Responses are edge-cached for 5 minutes (courtesy to the exchange; the
// feed itself is ~15-min delayed intraday, so 5 min loses nothing).

const TICKER_URL = "https://nsenairobi.nse.co.ke/nseticker/api/v1/ticker";
const TICKER_BODY = JSON.stringify({ nopage: "true", isinno: "KE3000009674" });
const HOME_URL = "https://www.nse.co.ke/";

const UPSTREAM_HEADERS = {
  "Content-Type": "application/json",
  Accept: "application/json",
  // Required: the exchange rejects any other Origin with 400 "Mismatch domain!".
  Origin: "https://www.nse.co.ke",
  Referer: "https://www.nse.co.ke/",
  "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
};

function round(v, nd) {
  if (typeof v !== "number" || !isFinite(v)) return null;
  const f = Math.pow(10, nd === undefined ? 2 : nd);
  return Math.round(v * f) / f;
}

// One clean row per ticker: prefer priced rows, then highest volume.
// Feed repeats issuers (stale ghost lines) — same rule as scripts/fetch_nse.py.
function dedupe(snap, ) {
  const best = new Map();
  for (const s of snap) {
    const t = String(s.issuer || "").trim().toUpperCase().replace(/[^A-Z0-9.\-]/g, "");
    if (!t) continue;
    const price = s.price;
    const score = [price != null ? 1 : 0, s.volume || 0, s.turnover || 0];
    const prev = best.get(t);
    if (!prev || cmp(score, prev.score) > 0) best.set(t, { score, s });
  }
  const out = [];
  for (const t of [...best.keys()].sort()) {
    const s = best.get(t).s;
    out.push({
      ticker: t,
      price: round(s.price),
      prev: round(s.prev_price),
      chg_pct: round(s.change),
      open: round(s.today_open),
      high: round(s.today_high),
      low: round(s.today_low),
      vol: Math.round(s.volume || 0),
      turnover: round(s.turnover || 0),
    });
  }
  return out;
}

function cmp(a, b) {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

async function fetchIndices() {
  try {
    const r = await fetch(HOME_URL, { headers: UPSTREAM_HEADERS });
    if (!r.ok) return null;
    const html = await r.text();
    const pat = /<h3>([^<]+)<\/h3>\s*<\/div>\s*<div[^>]*stat_figures[^>]*>\s*<p>\s*([\d,]+\.\d+|[\d,]+)\s*<span[^>]*>\s*(-?[\d,]+\.\d+|-?[\d,]+)/g;
    const found = {};
    let m;
    while ((m = pat.exec(html)) !== null) {
      const name = m[1].trim().toUpperCase();
      const value = parseFloat(m[2].replace(/,/g, ""));
      const change = parseFloat(m[3].replace(/,/g, ""));
      if (isFinite(value) && isFinite(change)) found[name] = { value, change };
    }
    const out = {};
    const map = { nasi: "NSE ALL SHARE INDEX", nse20: "NSE 20 SHARE INDEX", nse25: "NSE 25 SHARE INDEX" };
    for (const [k, label] of Object.entries(map)) if (found[label]) out[k] = found[label];
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  }
}

async function buildPayload() {
  const r = await fetch(TICKER_URL, {
    method: "POST",
    headers: UPSTREAM_HEADERS,
    body: TICKER_BODY,
  });
  if (!r.ok) throw new Error("NSE feed HTTP " + r.status);
  const raw = await r.json();
  const msg = raw.message || [];
  const snap = msg[0] && msg[0].snapshot;
  if (!snap || !snap.length) throw new Error("empty snapshot");
  const status = (msg[1] && msg[1].updated_at) || {};
  const indices = await fetchIndices();
  return {
    as_of: {
      date: status.date || null,
      time: status.time || null,
      market_status: status.market_status || "unknown",
    },
    fetched_utc: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
    live: true,
    indices,
    quotes: dedupe(snap),
  };
}

export async function onRequestGet(context) {
  const cache = caches.default;
  const keyUrl = new URL(context.request.url);
  keyUrl.pathname = "/__nse-board-cache";
  const cacheKey = new Request(keyUrl.toString(), { method: "GET" });

  const hit = await cache.match(cacheKey);
  if (hit) return hit;

  let payload;
  try {
    payload = await buildPayload();
  } catch (e) {
    // Upstream down: serve stale edge copy if we have one, else 502 so the
    // front-end falls back to the committed data/latest.json snapshot.
    return new Response(JSON.stringify({ error: String(e && e.message || e) }), {
      status: 502,
      headers: { "content-type": "application/json" },
    });
  }

  const resp = new Response(JSON.stringify(payload), {
    headers: {
      "content-type": "application/json",
      "cache-control": "public, max-age=60, s-maxage=300",
      "access-control-allow-origin": "*",
    },
  });
  context.waitUntil(cache.put(cacheKey, resp.clone()));
  return resp;
}
