/* SOKO 101 — client app: load exchange data, compute signals, render everything.
 * innerHTML note: all interpolated strings are either (a) our own curated
 * companies.js copy, or (b) numbers/ticker codes from the exchange feed that
 * scripts/fetch_nse.py sanitizes to [A-Z0-9.-] before they reach data/latest.json.
 * No raw user or third-party text is injected. */
(function () {
  "use strict";

  var CO = window.SOKO_COMPANIES || {};
  var LS_KEY = 'soko' + '101.wl.v1';
  var DEFAULT_WATCH = ["SCOM", "EQTY", "KCB", "EABL"];
  var state = { quotes: [], meta: {}, indices: null, asOf: null, history: [], histAvg: {}, sortKey: "turnover", sortDir: -1, watch: loadWatch() };

  function loadWatch() {
    try { var w = JSON.parse(localStorage.getItem(LS_KEY)); return Array.isArray(w) && w.length ? w : DEFAULT_WATCH.slice(); }
    catch (e) { return DEFAULT_WATCH.slice(); }
  }
  function saveWatch() { try { localStorage.setItem(LS_KEY, JSON.stringify(state.watch)); } catch (e) {} }

  function meta(t) {
    if (!state.meta[t]) {
      var c = CO[t];
      state.meta[t] = c ? { n: c.n, s: c.s || "Other", d: c.d || "", w: c.w || null, f: c.f || [] }
                        : { n: t, s: "Other", d: "", w: null, f: [] };
    }
    return state.meta[t];
  }

  /* ---------- formatting ---------- */
  function fmtP(n) { return n == null ? "—" : (n % 1 === 0 ? n.toString() : n.toFixed(2).replace(/0$/, "")); }
  function fmtMoney(n) {
    if (n == null) return "—";
    if (n >= 1e9) return (n / 1e9).toFixed(2) + "B";
    if (n >= 1e6) return (n / 1e6).toFixed(2) + "M";
    if (n >= 1e3) return (n / 1e3).toFixed(1) + "K";
    return Math.round(n).toString();
  }
  function fmtVol(n) { return n == null ? "—" : n.toLocaleString("en-KE"); }
  function sgn(c, dp) { if (c == null) return "—"; var s = c > 0 ? "+" : ""; return s + c.toFixed(dp === undefined ? 2 : dp) + "%"; }
  function cls(c) { return c == null ? "flat" : (c > 0 ? "pos" : (c < 0 ? "neg" : "flat")); }
  function liqTier(q) {
    if (q.price == null) return "susp";
    if (q.vol >= 100000) return "liquid";
    if (q.vol >= 10000) return "moderate";
    if (q.vol >= 1000) return "thin";
    return "frozen";
  }
  var LIQ_LABEL = { liquid: "Liquid", moderate: "Moderate", thin: "Thin", frozen: "Frozen", susp: "No data" };

  /* ---------- data loading ---------- */
  function bust(u) { return u + (u.indexOf("?") >= 0 ? "&" : "?") + "cb=" + Date.now(); }

  // Cron-committed snapshots live in the public GitHub repo; raw serves them
  // with CORS headers so history stays fresh no matter which host serves the page.
  var RAW = "https://raw.githubusercontent.com/pharisjohnson/soko101/main/";

  function fetchJson(u) {
    return fetch(bust(u), { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    });
  }

  function setData(d) {
    state.quotes = d.quotes || [];
    state.indices = d.indices || null;
    state.asOf = d.as_of || {};
    state.live = !!d.live;
  }

  function load() {
    // Prefer the live edge proxy (Cloudflare Pages Function /api/board),
    // then the cron-committed snapshot, then the same file from GitHub raw.
    fetchJson("api/board")
      .then(function (d) { if (!d.quotes || !d.quotes.length) throw new Error("empty"); return d; })
      .catch(function () { return fetchJson("data/latest.json"); })
      .catch(function () { return fetchJson(RAW + "data/latest.json"); })
      .then(function (d) { setData(d); return loadHistory(); })
      .then(render)
      .catch(function (e) {
        document.getElementById("summaryText").innerHTML =
          "Could not load market data (" + e.message + "). The page will fill in once the data file is available.";
        document.getElementById("statusText").textContent = "offline";
        document.getElementById("statusStamp").className = "stamp closed";
      });
  }

  function loadHistory() {
    return fetchJson(RAW + "data/history/index.json")
      .catch(function () { return fetchJson("data/history/index.json"); })
      .catch(function () { return []; })
      .then(function (dates) {
        state.histDates = dates || [];
        document.getElementById("sinceDate").textContent = state.histDates.length ? state.histDates[0] : "today";
        var past = state.histDates.slice(0, -1).slice(-10);
        if (!past.length) return;
        return Promise.all(past.map(function (d) {
          return fetchJson(RAW + "data/history/" + d + ".json").catch(function () { return null; });
        })).then(function (days) {
          var sums = {}, counts = {}, closes = {};
          days.forEach(function (day) {
            if (!day || !day.quotes) return;
            day.quotes.forEach(function (q) {
              if (q.vol > 0) { sums[q.ticker] = (sums[q.ticker] || 0) + q.vol; counts[q.ticker] = (counts[q.ticker] || 0) + 1; }
              if (q.price != null) closes[q.ticker] = q.price;
            });
          });
          Object.keys(sums).forEach(function (t) { if (counts[t] >= 2) state.histAvg[t] = sums[t] / counts[t]; });
          state.oldestClose = closes;
          state.histDays = days.filter(Boolean).length;
        });
      });
  }

  /* ---------- derived ---------- */
  function priced() { return state.quotes.filter(function (q) { return q.price != null; }); }
  function changed() { return priced().filter(function (q) { return q.chg_pct != null; }); }
  function topBy(arr, key, n, dir) {
    return arr.slice().sort(function (a, b) { return dir * (((b[key] == null ? -1e18 : b[key]) - (a[key] == null ? -1e18 : a[key]))); }).slice(0, n);
  }

  /* ---------- render ---------- */
  function render() {
    renderStamp(); renderTape(); renderIndices(); renderSummary(); renderMovers(); renderSignals(); renderBoard(); bindControls(); setupReveal();
  }

  function renderStamp() {
    var st = (state.asOf.market_status || "unknown").toLowerCase();
    var el = document.getElementById("statusStamp");
    el.className = "stamp " + (st === "open" ? "open" : "closed");
    document.getElementById("statusText").textContent = st === "open" ? "Market open" : "Market closed";
    var t = (state.asOf.time || "").replace(/\s*GMT\+3/i, "").replace(/\s*([AP]M)\s*/i, " $1 ");
    var src = state.live ? "Live exchange feed (edge-cached ~5 min)" : "Exchange snapshot · refreshed every 15 min on trading days";
    document.getElementById("asOf").textContent = "Data as of " + (state.asOf.date || "?") + " " + t.trim() + " EAT · " + src;
  }

  function renderTape() {
    var qs = topBy(priced(), "turnover", 40, 1);
    var html = qs.concat(qs).map(function (q) {
      return '<span class="tape-item"><b>' + q.ticker + "</b><span class='tp'>" + fmtP(q.price) + "</span><span class='" + cls(q.chg_pct) + "'>" + sgn(q.chg_pct) + "</span></span>";
    }).join("");
    document.getElementById("tapeTrack").innerHTML = html || "<span class='tape-item'><b>SOKO 101</b><span class='tp'>no data yet</span></span>";
  }

  function renderIndices() {
    var idx = state.indices || {};
    var cards = [
      ["nasi", "NSE All-Share (NASI)"],
      ["nse20", "NSE 20 Index"],
      ["nse25", "NSE 25 Index"]
    ];
    var html = cards.map(function (c) {
      var v = idx[c[0]];
      if (!v) return "";
      var up = v.change >= 0;
      return '<div class="panel idx-card"><div class="idx-name">' + c[1] + '</div><div class="idx-val">' + v.value.toLocaleString("en-KE", { minimumFractionDigits: 2 }) + '</div><div class="idx-chg ' + (up ? "pos" : "neg") + '">' + (up ? "▲ +" : "▼ ") + v.change.toFixed(2) + " pts</div></div>";
    });
    var ch = changed();
    var upN = ch.filter(function (q) { return q.chg_pct > 0; }).length;
    var dnN = ch.filter(function (q) { return q.chg_pct < 0; }).length;
    var tv = priced().reduce(function (s, q) { return s + (q.turnover || 0); }, 0);
    var vv = priced().reduce(function (s, q) { return s + (q.vol || 0); }, 0);
    html += '<div class="panel idx-card"><div class="idx-name">Breadth (up / down)</div><div class="idx-val"><span class="pos">' + upN + '</span> / <span class="neg">' + dnN + '</span></div><div class="idx-chg flat">' + (priced().length - upN - dnN) + " unchanged</div></div>";
    html += '<div class="panel idx-card"><div class="idx-name">Money moved today</div><div class="idx-val">KES ' + fmtMoney(tv) + "</div><div class=\"idx-chg flat\">" + fmtMoney(vv) + " shares traded</div></div>";
    document.getElementById("indexRow").innerHTML = html;
  }

  function renderSummary() {
    var ch = changed();
    var upN = ch.filter(function (q) { return q.chg_pct > 0; }).length;
    var dnN = ch.filter(function (q) { return q.chg_pct < 0; }).length;
    var word = upN > dnN * 1.3 ? "advanced" : (dnN > upN * 1.3 ? "fell" : "was mixed");
    var g = topBy(ch, "chg_pct", 1, 1)[0], l = topBy(ch, "chg_pct", 1, -1)[0];
    var m = topBy(priced(), "turnover", 1, 1)[0];
    var nasi = state.indices && state.indices.nasi;
    var s = "The Nairobi market <b>" + word + "</b>: <b class='" + (upN >= dnN ? "u" : "d") + "'>" + upN + " rose</b> and <b class='d'>" + dnN + " fell</b>";
    if (nasi) s += ", with the all-share index at <b class='" + (nasi.change >= 0 ? "u" : "d") + "'>" + nasi.value.toFixed(2) + " (" + sgn2(nasi.change) + " pts)</b>";
    s += ". ";
    if (m) s += "<b class='g'>KES " + fmtMoney(m.turnover) + "</b> of the day's money ran through <b>" + m.ticker + "</b> (" + meta(m.ticker).n + "). ";
    if (g && l) {
      s += "Top riser <b class='u'>" + g.ticker + " " + sgn(g.chg_pct) + "</b>";
      if (g.vol < 1000) s += " — but on just " + fmtVol(g.vol) + " shares, so treat it carefully";
      s += ". Biggest faller <b class='d'>" + l.ticker + " " + sgn(l.chg_pct) + "</b>";
      if (l.vol < 1000) s += " on only " + fmtVol(l.vol) + " shares";
      s += ".";
    }
    document.getElementById("summaryText").innerHTML = s;

    var total = Math.max(upN + dnN + (priced().length - upN - dnN), 1);
    document.getElementById("breadth").innerHTML =
      '<div class="adv" style="width:' + (upN / total * 100) + '%"></div>' +
      '<div class="dec" style="width:' + (dnN / total * 100) + '%"></div>' +
      '<div class="unc" style="width:' + ((priced().length - upN - dnN) / total * 100) + '%"></div>' +
      '<span class="breadth-legend"></span>';
  }
  function sgn2(n) { return (n >= 0 ? "+" : "") + n.toFixed(2); }

  function moverLi(q, mode) {
    var extra = "";
    if (mode === "chg" && q.vol < 1000) extra = ' <span class="thin-note">(' + fmtVol(q.vol) + " sh!)</span>";
    if (mode === "money") extra = ' <span class="thin-note">KES ' + fmtMoney(q.turnover) + "</span>";
    var val = mode === "money" ? fmtP(q.price) : sgn(q.chg_pct);
    return '<li data-t="' + q.ticker + '"><span class="mt">' + q.ticker + "</span><span class='mc " + (mode === "money" ? "" : cls(q.chg_pct)) + "'>" + val + extra + "</span></li>";
  }
  function renderMovers() {
    var ch = changed();
    document.getElementById("gainers").innerHTML = topBy(ch, "chg_pct", 5, 1).map(function (q) { return moverLi(q, "chg"); }).join("");
    document.getElementById("losers").innerHTML = topBy(ch, "chg_pct", 5, -1).map(function (q) { return moverLi(q, "chg"); }).join("");
    document.getElementById("money").innerHTML = topBy(priced(), "turnover", 5, 1).map(function (q) { return moverLi(q, "money"); }).join("");
    document.querySelectorAll(".movers-col li").forEach(function (li) {
      li.addEventListener("click", function () { openDrawer(li.getAttribute("data-t")); });
    });
  }

  /* ---------- signals ---------- */
  function sigCard(o) {
    return '<div class="panel signal tone-' + o.tone + '" data-reveal>' +
      "<h3><span class='sig-emoji'>" + o.emoji + "</span>" + o.title + "</h3>" +
      '<p class="sig-what">' + o.what + "</p>" +
      (o.chips ? '<div class="chips">' + o.chips + "</div>" : "") +
      "<details><summary>Why this matters</summary><p>" + o.why + "</p></details></div>";
  }
  function chip(q, extra) {
    return '<span class="chip" data-t="' + q.ticker + '">' + q.ticker +
      (q.chg_pct != null ? ' <span class="' + cls(q.chg_pct) + '">' + sgn(q.chg_pct) + "</span>" : "") +
      (extra ? ' <span class="cc-dim">' + extra + "</span>" : "") + "</span>";
  }

  function renderSignals() {
    var out = [], ch = changed(), pr = priced();

    var big = ch.filter(function (q) { return Math.abs(q.chg_pct) >= 3; }).sort(function (a, b) { return Math.abs(b.chg_pct) - Math.abs(a.chg_pct); });
    if (big.length) out.push(sigCard({
      tone: "up", emoji: "🚀", title: "Big movers today (±3% or more)",
      what: big.length + " stock" + (big.length === 1 ? "" : "s") + " moved 3%+ — on the NSE that's a real event.",
      chips: big.slice(0, 10).map(function (q) { return chip(q, fmtVol(q.vol) + " sh"); }).join(""),
      why: "A 3% single-day move is large for a mature market. But always pair the move with its volume: a big % on millions of shares means many people acted; a big % on a few hundred shares can be one trade. Click a ticker to see who moved it."
    }));

    var thin = ch.filter(function (q) { return Math.abs(q.chg_pct) >= 2 && q.vol < 1000 && q.vol > 0; })
                 .sort(function (a, b) { return Math.abs(b.chg_pct) - Math.abs(a.chg_pct); });
    if (thin.length) out.push(sigCard({
      tone: "warn", emoji: "🧊", title: "Thin ice — big moves on tiny volume",
      what: "These moved 2%+ but fewer than 1,000 shares changed hands.",
      chips: thin.slice(0, 10).map(function (q) { return chip(q, fmtVol(q.vol) + " sh"); }).join(""),
      why: "When only a handful of shares trade, one buyer or one seller sets the 'price'. Such moves say more about that person than about the company — they often evaporate the next day. This is the #1 trap for new investors on the NSE."
    }));

    var money = topBy(pr, "turnover", 5, 1).filter(function (q) { return q.turnover > 0; });
    if (money.length) out.push(sigCard({
      tone: "info", emoji: "💰", title: "Where the money actually went",
      what: "Top 5 by turnover (price × volume) — the day's real cash flow.",
      chips: money.map(function (q) { return chip(q, "KES " + fmtMoney(q.turnover)); }).join(""),
      why: "Turnover is more honest than % change: it weights conviction by money. Institutions can hide a small % move in a huge volume; they can't hide the shillings. If a stock keeps topping this list, institutions are active in it."
    }));

    var spikes = [];
    if (state.histAvg && Object.keys(state.histAvg).length) {
      pr.forEach(function (q) {
        var avg = state.histAvg[q.ticker];
        if (avg && avg >= 5000 && q.vol >= avg * 3 && q.vol >= 20000) spikes.push({ q: q, mult: q.vol / avg });
      });
      spikes.sort(function (a, b) { return b.mult - a.mult; });
    }
    if (spikes.length) {
      out.push(sigCard({
        tone: "up", emoji: "📢", title: "Unusual volume vs recent sessions",
        what: "Today's volume is 3×+ the recent daily average — something happened.",
        chips: spikes.slice(0, 8).map(function (s) { return chip(s.q, s.mult.toFixed(1) + "× avg"); }).join(""),
        why: "Price can lie; volume rarely does. A spike means new information (results, dividends, a big buyer) reached the market. Before acting, read the company's announcements on nse.co.ke — the reason is usually filed there."
      }));
    } else {
      var days = state.histDays || 0;
      out.push(sigCard({
        tone: "info", emoji: "📡", title: "Volume-spike radar is warming up",
        what: "This signal compares today's volume with the previous sessions. We've collected " + days + " day" + (days === 1 ? "" : "s") + " of history so far; it switches on automatically after ~3 trading days.",
        why: "Spike detection needs a baseline. Every trading day this site archives the full board, so the radar (and later, price-trend signals) get smarter on their own. Watching a signal appear over time is itself a lesson in why history matters."
      }));
    }

    var nearHi = [], nearLo = [];
    pr.forEach(function (q) {
      if (q.high == null || q.low == null || q.high <= q.low || q.vol < 5000 || q.chg_pct == null) return;
      var pos = (q.price - q.low) / (q.high - q.low);
      if (pos >= 0.9 && q.chg_pct > 0) nearHi.push(q);
      if (pos <= 0.1 && q.chg_pct < 0) nearLo.push(q);
    });
    if (nearHi.length || nearLo.length) out.push(sigCard({
      tone: "up", emoji: "🕯️", title: "Closed at the day's extreme",
      what: "Liquide stocks that finished within 10% of their day-high (buyers in control) or day-low (sellers in control).",
      chips: nearHi.slice(0, 5).map(function (q) { return chip(q, "near high"); }).concat(nearLo.slice(0, 5).map(function (q) { return chip(q, "near low"); })).join(""),
      why: "Where a stock closes inside its day range hints at momentum: closing near the high means buyers were still pushing at the bell. It's a candlestick-reading basic — the 'close location' — and works on any market."
    }));

    var pennies = pr.filter(function (q) { return q.price < 1; }).sort(function (a, b) { return (b.turnover || 0) - (a.turnover || 0); });
    if (pennies.length) out.push(sigCard({
      tone: "warn", emoji: "🪙", title: "Penny watch — shares under KES 1",
      what: pennies.length + " listings trade below one shilling.",
      chips: pennies.map(function (q) { return chip(q, "@" + fmtP(q.price)); }).join(""),
      why: "Sub-KES-1 stocks feel 'cheap' — 50 cents can't fall much, right? Wrong: they can fall to 10 cents (−80%), and many are struggling or restructured companies (Uchumi, Home Afrika). A low share price tells you nothing about value; check the company's story first."
    }));

    var frozen = pr.filter(function (q) { return q.vol === 0; });
    if (frozen.length) out.push(sigCard({
      tone: "info", emoji: "🥶", title: "Frozen board — zero trades today",
      what: frozen.length + " securities changed no hands at all today.",
      chips: frozen.slice(0, 8).map(function (q) { return chip(q, "@" + fmtP(q.price)); }).join("") + (frozen.length > 8 ? '<span class="chip cc-dim">+' + (frozen.length - 8) + " more</span>" : ""),
      why: "No trades means no market: if you bought yesterday at 'the price', there may be no buyer today at any price. Some (Kurwitu, tea estates) are simply closely held; others are in trouble. Liquidity is a feature, not a detail — on the NSE it's often the difference between investing and being stuck."
    }));

    var news = state.quotes.filter(function (q) { return (meta(q.ticker).f || []).indexOf("new") >= 0; });
    if (news.length) out.push(sigCard({
      tone: "up", emoji: "✨", title: "New on the NSE",
      what: "Recently listed securities — Kenya's market is having a moment.",
      chips: news.map(function (q) { return chip(q, q.price != null ? "@" + fmtP(q.price) : ""); }).join(""),
      why: "DNTE is Kenya's first GDR (a receipt for Nigeria's Dangote Refinery shares), WSAB a new banking ETF, QMRT the QuickMart supermarket chain, KPC the state fuel-pipeline monopoly, ALP a dollar property fund. New listings often swing hard before settling — exciting to watch, risky to chase on day one."
    }));

    var dead = state.quotes.filter(function (q) { return q.price == null; });
    if (dead.length) out.push(sigCard({
      tone: "down", emoji: "🚫", title: "No price data — suspended or gone",
      what: dead.map(function (q) { return q.ticker; }).join(", ") + " show no tradable price in the feed.",
      chips: dead.map(function (q) { return chip(q, ""); }).join(""),
      why: "ARM Cement is in administration, National Bank was absorbed into KCB, Deacons collapsed under debt. Their rows persist in the exchange feed but you cannot buy them. Lesson: a company can leave the market entirely — one more reason to favour businesses you can research and that keep filing results."
    }));

    var sectors = {};
    ch.forEach(function (q) {
      var s = meta(q.ticker).s;
      (sectors[s] = sectors[s] || []).push(q.chg_pct);
    });
    var secAvg = Object.keys(sectors).filter(function (s) { return sectors[s].length >= 2; }).map(function (s) {
      return { s: s, avg: sectors[s].reduce(function (a, b) { return a + b; }, 0) / sectors[s].length };
    }).sort(function (a, b) { return b.avg - a.avg; });
    if (secAvg.length >= 2) {
      var hot = secAvg.slice(0, 2), cold = secAvg.slice(-2).reverse();
      out.push(sigCard({
        tone: "info", emoji: "🧭", title: "Sector pulse — who led, who lagged",
        what: "Average move per sector: <strong class='pos'>" + hot[0].s + " " + sgn(hot[0].avg) + "</strong>" + (hot[1] ? ", <strong class='pos'>" + hot[1].s + " " + sgn(hot[1].avg) + "</strong>" : "") +
              " · weakest: <strong class='neg'>" + cold[0].s + " " + sgn(cold[0].avg) + "</strong>" + (cold[1] ? ", <strong class='neg'>" + cold[1].s + " " + sgn(cold[1].avg) + "</strong>" : "") + ".",
        why: "Money rotates: some days banks lead, some days energy or farming does. Watching sector pulses teaches you that markets move in groups — and that diversifying across sectors smooths your ride."
      }));
    }

    document.getElementById("signalsGrid").innerHTML = out.join("");
    bindChipClicks(document.getElementById("signalsGrid"));
  }

  function bindChipClicks(root) {
    root.querySelectorAll(".chip[data-t]").forEach(function (c) {
      c.addEventListener("click", function () { openDrawer(c.getAttribute("data-t")); });
    });
  }

  /* ---------- board table ---------- */
  function renderBoard() {
    var q = document.getElementById("boardSearch").value.trim().toLowerCase();
    var sec = document.getElementById("sectorFilter").value;
    var wOnly = document.getElementById("watchOnly").checked;
    var rows = state.quotes.filter(function (x) {
      var m = meta(x.ticker);
      if (wOnly && state.watch.indexOf(x.ticker) < 0) return false;
      if (sec && m.s !== sec) return false;
      if (q && x.ticker.toLowerCase().indexOf(q) < 0 && m.n.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var k = state.sortKey, dir = state.sortDir;
    rows.sort(function (a, b) {
      var av, bv;
      if (k === "ticker" || k === "sector") { av = k === "ticker" ? a.ticker : meta(a.ticker).s; bv = k === "ticker" ? b.ticker : meta(b.ticker).s; return dir * av.localeCompare(bv); }
      av = a[k] == null ? -Infinity : a[k]; bv = b[k] == null ? -Infinity : b[k];
      return dir * (av - bv);
    });
    document.getElementById("boardCount").textContent = rows.length + " shown of " + state.quotes.length;
    var html = rows.map(function (x) {
      var m = meta(x.ticker);
      var tier = liqTier(x);
      var tags = "";
      if ((m.f || []).indexOf("new") >= 0) tags += '<span class="tag new">New</span>';
      if ((m.f || []).indexOf("etf") >= 0) tags += '<span class="tag etf">ETF</span>';
      if ((m.f || []).indexOf("reit") >= 0) tags += '<span class="tag reit">REIT</span>';
      if ((m.f || []).indexOf("gdr") >= 0) tags += '<span class="tag gdr">GDR</span>';
      if ((m.f || []).indexOf("suspended") >= 0 || (m.f || []).indexOf("merged") >= 0 || (m.f || []).indexOf("inactive") >= 0) tags += '<span class="tag susp">Stopped</span>';
      var starred = state.watch.indexOf(x.ticker) >= 0;
      return '<tr data-t="' + x.ticker + '" class="' + (tier === "frozen" || x.price == null ? "frozen" : "") + '">' +
        '<td><span class="tk">' + x.ticker + "</span>" + tags + "</td>" +
        '<td class="co hide-sm">' + m.n + "</td>" +
        '<td class="hide-md"><span class="sector-chip">' + m.s + "</span></td>" +
        '<td class="num">' + fmtP(x.price) + "</td>" +
        '<td class="num ' + cls(x.chg_pct) + '">' + sgn(x.chg_pct) + "</td>" +
        '<td class="num hide-md">' + fmtVol(x.vol) + "</td>" +
        '<td class="num hide-sm">' + (x.turnover ? fmtMoney(x.turnover) : "—") + "</td>" +
        '<td class="hide-lg"><span class="liq l-' + tier + '">' + LIQ_LABEL[tier] + "</span></td>" +
        '<td class="star-cell"><button class="star ' + (starred ? "on" : "") + '" data-star="' + x.ticker + '" aria-label="watchlist">★</button></td>' +
        "</tr>";
    }).join("");
    var body = document.getElementById("boardBody");
    body.innerHTML = html || '<tr><td colspan="9" style="padding:24px;color:var(--faint)">No securities match that filter.</td></tr>';
    body.querySelectorAll("tr[data-t]").forEach(function (tr) {
      tr.addEventListener("click", function (e) {
        if (e.target.closest("[data-star]")) return;
        openDrawer(tr.getAttribute("data-t"));
      });
    });
    body.querySelectorAll("[data-star]").forEach(function (b) {
      b.addEventListener("click", function (e) {
        e.stopPropagation();
        toggleWatch(b.getAttribute("data-star"));
        b.classList.toggle("on");
        if (document.getElementById("watchOnly").checked) renderBoard();
      });
    });

    // sector filter options
    var sel = document.getElementById("sectorFilter");
    if (!sel.options.length) {
      var sectors = {};
      state.quotes.forEach(function (x) { sectors[meta(x.ticker).s] = 1; });
      sel.innerHTML = '<option value="">All sectors</option>' + Object.keys(sectors).sort().map(function (s) { return '<option value="' + s + '">' + s + "</option>"; }).join("");
    }
  }

  function bindControls() {
    document.getElementById("boardSearch").addEventListener("input", renderBoard);
    document.getElementById("sectorFilter").addEventListener("change", renderBoard);
    document.getElementById("watchOnly").addEventListener("change", renderBoard);
    document.querySelectorAll("th.sortable").forEach(function (th) {
      th.addEventListener("click", function () {
        var k = th.getAttribute("data-sort");
        if (state.sortKey === k) state.sortDir *= -1; else { state.sortKey = k; state.sortDir = -1; }
        renderBoard();
      });
    });
    document.getElementById("copyBrief").addEventListener("click", copyBrief);
    document.getElementById("drawerClose").addEventListener("click", closeDrawer);
    document.getElementById("drawerOverlay").addEventListener("click", closeDrawer);
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeDrawer(); });
  }

  /* ---------- watchlist ---------- */
  function toggleWatch(t) {
    var i = state.watch.indexOf(t);
    if (i >= 0) state.watch.splice(i, 1); else state.watch.push(t);
    saveWatch();
    toast(i >= 0 ? t + " removed from watchlist" : "★ " + t + " added to watchlist");
  }

  /* ---------- drawer ---------- */
  function find(t) { for (var i = 0; i < state.quotes.length; i++) if (state.quotes[i].ticker === t) return state.quotes[i]; return null; }

  function openDrawer(t) {
    var q = find(t); if (!q) return;
    var m = meta(t);
    var tier = liqTier(q);
    var flags = m.f || [];
    var tagHtml = flags.map(function (f) {
      var map = { new: ["new", "New listing"], etf: ["etf", "ETF"], reit: ["reit", "REIT"], gdr: ["gdr", "GDR"], gems: ["etf", "GEMS segment"], aims: ["etf", "AIMS segment"], usp: ["etf", "Unquoted platform"], cross: ["etf", "Cross-listed"], suspended: ["susp", "Suspended"], merged: ["susp", "Merged away"], inactive: ["susp", "Inactive"] };
      return map[f] ? '<span class="tag ' + map[f][0] + '">' + map[f][1] + "</span>" : "";
    }).join(" ");

    var note = "", noteCls = "";
    if (q.price == null) { note = "This security has no tradable price in the exchange feed right now — it is suspended, merged or dormant. You cannot buy it through a normal order."; noteCls = "warn"; }
    else if (tier === "frozen") { note = "Liquidity warning: almost nothing traded today. Buying in is easy; getting out at this price may not be."; noteCls = "warn"; }
    else if (tier === "thin") { note = "Heads-up: trading is thin (under 10,000 shares today). Prices here can jump around on single orders."; noteCls = ""; }
    else if (q.price < 1) { note = "This is a penny stock (under KES 1). Low price ≠ low risk — read the company story first."; noteCls = ""; }

    var trendHtml = "";
    if (state.oldestClose && state.oldestClose[t] != null && q.price != null) {
      var d = (q.price - state.oldestClose[t]) / state.oldestClose[t] * 100;
      if (Math.abs(d) >= 0.01) trendHtml = '<div class="dw-stat"><div class="k">Since ' + (state.histDates && state.histDates.length > 1 ? state.histDates[0].slice(5) : "—") + "</div><div class='v " + cls(d) + "'>" + sgn(d, 1) + "</div></div>";
    }

    var links = '<div class="dw-links">' +
      '<a href="https://www.mansamarkets.com/kenya/' + t.toLowerCase() + '" target="_blank" rel="noopener">Profile &amp; charts — Mansa Markets <span class="arr">↗</span></a>' +
      '<a href="https://kenyastocks.co.ke/stocks/' + t.toLowerCase() + '" target="_blank" rel="noopener">Dividends &amp; history — KenyaStocks <span class="arr">↗</span></a>' +
      '<a href="https://www.nse.co.ke/listed-company-announcements/" target="_blank" rel="noopener">Official announcements — NSE <span class="arr">↗</span></a>' +
      (m.w ? '<a href="' + m.w + '" target="_blank" rel="noopener">Company website <span class="arr">↗</span></a>' : "") +
      "</div>";

    var starred = state.watch.indexOf(t) >= 0;
    document.getElementById("drawerBody").innerHTML =
      '<div class="dw-head"><div class="dw-ticker">' + t + "</div>" +
      '<h2 class="dw-name">' + m.n + "</h2>" +
      '<div class="dw-sector"><span class="sector-chip">' + m.s + "</span>" + tagHtml + "</div>" +
      '<div class="dw-price-row"><span class="dw-price">' + (q.price == null ? "—" : fmtP(q.price) + " <small style='font-size:.45em;color:var(--faint)'>KES</small>") + '</span>' +
      '<span class="dw-chg ' + cls(q.chg_pct) + '">' + sgn(q.chg_pct) + "</span></div>" +
      (m.d ? '<p class="dw-desc">' + m.d + "</p>" : "") +
      (note ? '<div class="dw-note ' + noteCls + '">' + note + "</div>" : "") +
      '<div class="dw-stats">' +
        '<div class="dw-stat"><div class="k">Prev close</div><div class="v">' + fmtP(q.prev) + "</div></div>" +
        '<div class="dw-stat"><div class="k">Day high</div><div class="v">' + fmtP(q.high) + "</div></div>" +
        '<div class="dw-stat"><div class="k">Day low</div><div class="v">' + fmtP(q.low) + "</div></div>" +
        '<div class="dw-stat"><div class="k">Volume</div><div class="v">' + fmtMoney(q.vol) + "</div></div>" +
        '<div class="dw-stat"><div class="k">Turnover</div><div class="v">' + (q.turnover ? "KES " + fmtMoney(q.turnover) : "—") + "</div></div>" +
        '<div class="dw-stat"><div class="k">Liquidity</div><div class="v"><span class="liq l-' + tier + '">' + LIQ_LABEL[tier] + "</span></div></div>" +
        trendHtml +
      "</div>" + links +
      '<button class="dw-wl ' + (starred ? "on" : "") + '" id="dwWatch">' + (starred ? "★ On your watchlist" : "☆ Add to watchlist") + "</button></div>";

    document.getElementById("dwWatch").addEventListener("click", function () {
      toggleWatch(t);
      var on = state.watch.indexOf(t) >= 0;
      this.className = "dw-wl " + (on ? "on" : "");
      this.textContent = on ? "★ On your watchlist" : "☆ Add to watchlist";
      renderBoard();
    });

    var d = document.getElementById("drawer"), o = document.getElementById("drawerOverlay");
    d.hidden = false; o.hidden = false;
    void d.offsetWidth; // force reflow: transition runs even when rAF is throttled (background tabs)
    d.classList.add("show"); o.classList.add("show");
  }

  function closeDrawer() {
    var d = document.getElementById("drawer"), o = document.getElementById("drawerOverlay");
    d.classList.remove("show"); o.classList.remove("show");
    setTimeout(function () { d.hidden = true; o.hidden = true; }, 260);
  }

  /* ---------- brief ---------- */
  function copyBrief() {
    var ch = changed();
    var g = topBy(ch, "chg_pct", 5, 1), l = topBy(ch, "chg_pct", 5, -1);
    var d = state.asOf.date || "", t = (state.asOf.time || "").replace(/\s*GMT\+3/i, "").replace(/(\d+:\d+)\s*[AP]M/i, "$1");
    var iso = d;
    var m = d.match(/(\d{2})\/(\d{2})\/(\d{4})/); if (m) iso = m[3] + "-" + m[2] + "-" + m[1];
    var lines = ["NSE Kenya Briefing — " + iso + " " + t.trim() + " EAT", "Market: " + (state.asOf.market_status || "?"), ""];
    lines.push("Top gainers:");
    g.forEach(function (q) { lines.push("  " + pad(q.ticker) + sgn(q.chg_pct, 1).replace("%", "%") + "  @" + fmtP(q.price)); });
    lines.push("", "Top losers:");
    l.forEach(function (q) { lines.push("  " + pad(q.ticker) + sgn(q.chg_pct, 1) + "  @" + fmtP(q.price)); });
    lines.push("", "Watchlist (" + state.watch.length + "):");
    state.watch.forEach(function (t2) {
      var q = find(t2);
      if (q && q.price != null) lines.push("  " + pad(t2) + "HOLD (" + (q.chg_pct == null ? "+0" : sgn(q.chg_pct, 1).replace("%", "")) + ") @" + fmtP(q.price) + " KES");
      else lines.push("  " + pad(t2) + "no price data");
    });
    lines.push("", "Full board & lessons: https://soko101.pages.dev/", "Trade manually on your broker. Not financial advice.");
    var text = lines.join("\n");
    navigator.clipboard.writeText(text).then(function () { toast("Brief copied — paste anywhere"); }, function () { toast("Copy failed — select manually"); console.log(text); });
  }
  function pad(t) { return t + " ".repeat(Math.max(1, 6 - t.length)); }

  function toast(msg) {
    var el = document.getElementById("toast");
    el.textContent = msg; el.hidden = false;
    void el.offsetWidth; // reflow instead of rAF — visible even in throttled tabs
    el.classList.add("show");
    clearTimeout(el._t);
    el._t = setTimeout(function () { el.classList.remove("show"); setTimeout(function () { el.hidden = true; }, 250); }, 2200);
  }

  /* ---------- reveal (fail-open) ---------- */
  function setupReveal() {
    var els = document.querySelectorAll("[data-reveal]");
    if (!("IntersectionObserver" in window)) { els.forEach(function (e) { e.classList.add("rv"); }); return; }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add("rv"); io.unobserve(en.target); } });
    }, { rootMargin: "0px 0px -40px 0px" });
    els.forEach(function (e) { io.observe(e); });
    setTimeout(function () { els.forEach(function (e) { e.classList.add("rv"); }); }, 2500); // safety pass
  }

  /* mark major panels for reveal */
  document.querySelectorAll(".lesson, .resource, .idx-card").forEach(function (e) { e.setAttribute("data-reveal", ""); });

  load();
})();
