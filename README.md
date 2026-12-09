# Soko 101 — the Kenyan stock market, explained

An education-first dashboard for the **Nairobi Securities Exchange (NSE)**, built for
newbie investors: the whole board, plain-English signals, company profiles, and
learning resources. **Not financial advice.**

Live (primary, Cloudflare Pages + live edge feed): https://soko101.pages.dev/
Mirror (GitHub Pages, cron-refreshed snapshots): https://pharisjohnson.github.io/soko101/

## How it works

```
Hermes cronjob (weekdays 09:00-15:45 + 17:05 EAT, no_agent watchdog)
   └── scripts/cron_update.sh
         └── scripts/fetch_nse.py
               ├── POST nsenairobi.nse.co.ke/nseticker/api/v1/ticker   (official exchange widget feed)
               ├── GET  nse.co.ke homepage → NASI / NSE20 / NSE25 / totals
               ├── dedupes ghost rows, sanitizes tickers
               └── writes data/latest.json + data/history/<date>.json (only when data moved)
         └── git commit + push → GitHub Pages redeploys → site fetches data/*.json same-origin
```

No backend, no keys, no cost. The browser never calls the NSE API directly
(it is origin-locked to nse.co.ke), which is why the fetch runs server-side.
A GitHub Actions workflow (`.github/workflows/update-data.yml`, kept on disk)
can replace the local cron once the gh token has the `workflow` scope:
`gh auth refresh -h github.com -s workflow`.

## Layout

| Path | What |
|---|---|
| `index.html` / `styles.css` / `app.js` | The site (vanilla JS, no build step) |
| `companies.js` | Curated metadata: names, sectors, plain-English descriptions, links |
| `scripts/fetch_nse.py` | The data pipeline (stdlib Python 3) |
| `scripts/cron_update.sh` | Silent watchdog run by the Hermes cronjob (prints only on failure) |
| `data/latest.json` | Newest snapshot (auto-updated) |
| `data/history/` | One file per trading day — accumulates forever; powers volume-spike and trend signals |

## Signals (computed client-side)

Big movers · thin-ice moves (big % on tiny volume) · money flow (turnover leaders) ·
unusual volume vs recent sessions (activates after ~3 days of history) · closed at day
extreme · penny watch · frozen board (zero trades) · new listings · suspended lines ·
sector pulse. Every signal ships with a "Why this matters" lesson.

## Local development

```bash
python -m http.server 8080
# open http://localhost:8080
python scripts/fetch_nse.py   # refresh data manually
```

## Data quirks handled

- The feed repeats issuers (stale lines, e.g. three KPLC rows) → deduped by preferring priced rows with volume.
- Suspended/merged tickers (ARM, NBK, DCON) return `price: null` → shown as "No data", excluded from movers.
- Brand-new listings (WSAB) have `prev_price: null` → excluded from % movers until they have a close.
- `change` from the feed is already percent (verified against the exchange homepage tables).

Built by Noon Studio · Nairobi.
