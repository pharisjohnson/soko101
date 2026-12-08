#!/bin/bash
# Soko 101 data refresh — runs from Hermes cron (no_agent watchdog).
# Prints NOTHING on success; one short line on failure (gets delivered).
cd "/c/Users/Convenience/Downloads/Matata-devs/soko101" || { echo "soko101: repo missing"; exit 0; }

if ! python scripts/fetch_nse.py >/dev/null 2>&1; then
  echo "soko101: NSE fetch failed — site keeps last-known-good data"
  exit 0
fi

git add data/ 2>/dev/null
if ! git diff --cached --quiet; then
  git -c user.name="soko-bot" -c user.email="soko-bot@local" commit -q -m "data: NSE snapshot $(date -u +%Y-%m-%dT%H:%M:%SZ)" || { echo "soko101: git commit failed"; exit 0; }
  if ! git push -q origin main 2>/dev/null; then
    git pull -q --rebase origin main 2>/dev/null
    git push -q origin main 2>/dev/null || echo "soko101: git push failed"
  fi
fi
exit 0
