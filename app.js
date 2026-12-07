/* Bitcoin Pulse Reader — all signals computed in the browser from public, key-free, CORS-friendly APIs.
   Read-only. No accounts, no keys, no trading. Missing data is shown as "unavailable", never faked. */
(() => {
'use strict';
const REFRESH_MS = 120000;
const PT = 'America/Los_Angeles';
const $ = (id) => document.getElementById(id);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const isNum = (x) => typeof x === 'number' && isFinite(x);
const fmtPT = (ms, secs = true) => new Intl.DateTimeFormat('en-US', { timeZone: PT, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', ...(secs ? { second: '2-digit' } : {}) }).format(ms) + ' PT';
const fmtHr = (ms) => new Intl.DateTimeFormat('en-US', { timeZone: PT, hour: 'numeric' }).format(ms);
const fmtDay = (ms) => new Intl.DateTimeFormat('en-US', { timeZone: PT, month: 'short', day: 'numeric' }).format(ms);
const usd = (x, d = 0) => isNum(x) ? '$' + x.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d }) : 'n/a';
const usdS = (x) => { if (!isNum(x)) return 'n/a'; const a = Math.abs(x); return '$' + (a >= 1e12 ? (x / 1e12).toFixed(2) + 'T' : a >= 1e9 ? (x / 1e9).toFixed(2) + 'B' : a >= 1e6 ? (x / 1e6).toFixed(2) + 'M' : a >= 1e3 ? (x / 1e3).toFixed(1) + 'K' : x.toFixed(0)); };
const pct = (x, d = 2, sign = true) => isNum(x) ? (sign && x > 0 ? '+' : '') + x.toFixed(d) + '%' : 'n/a';
const num = (x, d = 1) => isNum(x) ? x.toFixed(d) : 'n/a';
const sgnCls = (x) => !isNum(x) ? 'flat' : x > 0 ? 'up' : x < 0 ? 'dn' : 'flat';

/* ---------- fetch helpers ---------- */
const SRC = {}; // status registry
async function getJSON(url, opt = {}) {
  const ac = new AbortController(); const to = setTimeout(() => ac.abort(), 12000);
  try {
    const r = await fetch(url, { ...opt, signal: ac.signal, cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(to); }
}
async function safe(key, fn) {
  const t0 = performance.now();
  try { const v = await fn(); if (v == null) throw new Error('empty'); SRC[key] = { ok: true, ms: Math.round(performance.now() - t0) }; return v; }
  catch (e) { SRC[key] = { ok: false, err: (e && e.name === 'AbortError') ? 'timeout' : String(e && e.message || e) }; return null; }
}
const CB = 'https://api.exchange.coinbase.com';
const OKX = 'https://www.okx.com/api/v5';
async function okx(path) { const j = await getJSON(OKX + path); if (j.code !== '0') throw new Error('OKX ' + j.code); return j.data; }

/* ---------- candles (Coinbase -> Kraken -> OKX fallback) ---------- */
const norm = (rows) => rows.filter(r => [r.t, r.o, r.h, r.l, r.c].every(isNum)).sort((a, b) => a.t - b.t);
async function candles(key, gran, krInt, okBar) {
  const tryCB = async () => { const j = await getJSON(`${CB}/products/BTC-USD/candles?granularity=${gran}`); return { src: 'Coinbase', data: norm(j.map(a => ({ t: a[0] * 1000, l: +a[1], h: +a[2], o: +a[3], c: +a[4], v: +a[5] }))) }; };
  const tryKR = async () => { const j = await getJSON(`https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=${krInt}`); if (j.error && j.error.length) throw new Error(j.error[0]); const k = Object.keys(j.result).find(x => x !== 'last'); return { src: 'Kraken', data: norm(j.result[k].map(a => ({ t: a[0] * 1000, o: +a[1], h: +a[2], l: +a[3], c: +a[4], v: +a[6] }))) }; };
  const tryOK = async () => { const d = await okx(`/market/candles?instId=BTC-USDT&bar=${okBar}&limit=300`); return { src: 'OKX', data: norm(d.map(a => ({ t: +a[0], o: +a[1], h: +a[2], l: +a[3], c: +a[4], v: +a[5] }))) }; };
  for (const f of [tryCB, tryKR, tryOK]) {
    const t0 = performance.now();
    try { const r = await f(); if (r.data.length < 60) throw new Error('too few candles'); SRC[key] = { ok: true, ms: Math.round(performance.now() - t0), via: r.src }; return r; } catch (e) { SRC[key] = { ok: false, err: String(e.message || e) }; }
  }
  return null;
}

/* ---------- indicator math ---------- */
function ema(vals, n) { const out = new Array(vals.length).fill(null); if (vals.length < n) return out; let e = vals.slice(0, n).reduce((a, b) => a + b, 0) / n; out[n - 1] = e; const k = 2 / (n + 1); for (let i = n; i < vals.length; i++) { e = vals[i] * k + e * (1 - k); out[i] = e; } return out; }
const last = (a) => a[a.length - 1];
function rsi(closes, n = 14) { if (closes.length < n + 2) return null; let g = 0, l = 0; for (let i = 1; i <= n; i++) { const d = closes[i] - closes[i - 1]; d >= 0 ? g += d : l -= d; } g /= n; l /= n; for (let i = n + 1; i < closes.length; i++) { const d = closes[i] - closes[i - 1]; g = (g * (n - 1) + Math.max(d, 0)) / n; l = (l * (n - 1) + Math.max(-d, 0)) / n; } return l === 0 ? 100 : 100 - 100 / (1 + g / l); }
function sma(a, n) { return a.map((_, i) => i < n - 1 || a.slice(i - n + 1, i + 1).some(x => x == null) ? null : a.slice(i - n + 1, i + 1).reduce((s, x) => s + x, 0) / n); }
function stoch(cs, n = 14) { const raw = cs.map((c, i) => { if (i < n - 1) return null; const w = cs.slice(i - n + 1, i + 1); const hh = Math.max(...w.map(x => x.h)), ll = Math.min(...w.map(x => x.l)); return hh === ll ? 50 : (c.c - ll) / (hh - ll) * 100; }); const k = sma(raw, 3), d = sma(k, 3); return { k: last(k), d: last(d) }; }
function macdHist(closes) { const e12 = ema(closes, 12), e26 = ema(closes, 26); const m = closes.map((_, i) => e12[i] != null && e26[i] != null ? e12[i] - e26[i] : null); const idx = m.findIndex(x => x != null); if (idx < 0) return null; const sig = ema(m.slice(idx), 9); const h = sig.map((s, i) => s == null ? null : m[idx + i] - s); const a = last(h), b = h[h.length - 2]; return a == null ? null : { hist: a, prev: b, macd: last(m) }; }
function atr(cs, n = 14) { const tr = cs.map((c, i) => i === 0 ? c.h - c.l : Math.max(c.h - c.l, Math.abs(c.h - cs[i - 1].c), Math.abs(c.l - cs[i - 1].c))); const out = new Array(cs.length).fill(null); if (cs.length <= n) return out; let a = tr.slice(1, n + 1).reduce((s, x) => s + x, 0) / n; out[n] = a; for (let i = n + 1; i < cs.length; i++) { a = (a * (n - 1) + tr[i]) / n; out[i] = a; } return out; }
function stdev(a) { if (a.length < 3) return null; const m = a.reduce((s, x) => s + x, 0) / a.length; return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); }
const logRets = (cs) => cs.slice(1).map((c, i) => Math.log(c.c / cs[i].c));
const median = (a) => { const s = a.slice().sort((x, y) => x - y); const m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };
function aggregate(cs, ms) { const out = []; for (const c of cs) { const b = Math.floor(c.t / ms) * ms; const L = last(out); if (L && L.t === b) { L.h = Math.max(L.h, c.h); L.l = Math.min(L.l, c.l); L.c = c.c; L.v += c.v || 0; } else out.push({ t: b, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v || 0 }); } return out; }
function fractals(cs, w = 3) { const hi = [], lo = []; for (let i = w; i < cs.length - w; i++) { let isH = true, isL = true; for (let j = 1; j <= w; j++) { if (cs[i].h <= cs[i - j].h || cs[i].h < cs[i + j].h) isH = false; if (cs[i].l >= cs[i - j].l || cs[i].l > cs[i + j].l) isL = false; } if (isH) hi.push({ p: cs[i].h, t: cs[i].t }); if (isL) lo.push({ p: cs[i].l, t: cs[i].t }); } return { hi, lo }; }

/* ---------- levels (support / resistance) ---------- */
function buildLevels(price, c1h, c1d) {
  const cand = [];
  const f1 = fractals(c1h, 3); f1.hi.forEach(x => cand.push({ p: x.p, k: 'swing high (1h)' })); f1.lo.forEach(x => cand.push({ p: x.p, k: 'swing low (1h)' }));
  const f2 = fractals(c1d, 3); f2.hi.forEach(x => cand.push({ p: x.p, k: 'swing high (daily)', w: 2 })); f2.lo.forEach(x => cand.push({ p: x.p, k: 'swing low (daily)', w: 2 }));
  if (c1d.length >= 3) { const pd = c1d[c1d.length - 2]; const P = (pd.h + pd.l + pd.c) / 3; [['pivot', P], ['R1 pivot', 2 * P - pd.l], ['S1 pivot', 2 * P - pd.h], ['R2 pivot', P + pd.h - pd.l], ['S2 pivot', P - (pd.h - pd.l)]].forEach(([k, p]) => cand.push({ p, k: "yesterday's " + k })); }
  const last24 = c1h.slice(-24); if (last24.length) { cand.push({ p: Math.max(...last24.map(c => c.h)), k: '24h high' }); cand.push({ p: Math.min(...last24.map(c => c.l)), k: '24h low' }); }
  const rel = cand.filter(x => isNum(x.p) && Math.abs(x.p / price - 1) < 0.2).sort((a, b) => a.p - b.p);
  const cl = []; for (const x of rel) { const L = last(cl); if (L && Math.abs(x.p / (L.sum / L.cnt) - 1) < 0.004) { L.n += (x.w || 1); L.sum += x.p; L.cnt++; L.kinds.push(x.k); } else cl.push({ sum: x.p, cnt: 1, n: (x.w || 1), kinds: [x.k] }); }
  const lv = cl.map(c => ({ p: c.sum / c.cnt, n: c.n, kinds: [...new Set(c.kinds)] }));
  const res = lv.filter(x => x.p > price * 1.0008).sort((a, b) => a.p - b.p).slice(0, 3);
  const sup = lv.filter(x => x.p < price * 0.9992).sort((a, b) => b.p - a.p).slice(0, 3);
  return { res, sup };
}

/* ---------- load all data ---------- */
let LIQ_CT = null;
async function liqCT() { if (LIQ_CT) return LIQ_CT; const [a] = await okx('/public/instruments?instType=SWAP&instId=BTC-USDT-SWAP'); const [b] = await okx('/public/instruments?instType=SWAP&instId=BTC-USD-SWAP'); const ct = { usdt: +a.ctVal, usd: +b.ctVal, ccyA: a.ctValCcy, ccyB: b.ctValCcy }; if (!(ct.usdt > 0 && ct.usd > 0) || ct.ccyA !== 'BTC') throw new Error('contract spec'); LIQ_CT = ct; return ct; }
async function liquidations() {
  const ct = await liqCT(); const now = Date.now(); const events = []; const covered = [];
  for (const [uly, kind] of [['BTC-USDT', 'usdt'], ['BTC-USD', 'usd']]) {
    let after = ''; let from = now - 3600e3;
    for (let p = 0; p < 6; p++) {
      const d = await okx(`/public/liquidation-orders?instType=SWAP&uly=${uly}&state=filled${after}`);
      const det = d.flatMap(x => x.details || []);
      if (!det.length) break;
      for (const e of det) { const sz = +e.sz, px = +e.bkPx, ts = +e.ts; if (![sz, px, ts].every(isNum)) continue; events.push({ ts, usd: kind === 'usdt' ? sz * ct.usdt * px : sz * ct.usd, side: e.posSide }); }
      const o = Math.min(...det.map(e => +e.ts));
      if (o <= now - 3600e3 || det.length < 100) break;
      from = o; after = '&after=' + o; // hit the page cap before reaching 1h: window starts at the oldest event we saw
      if (p === 5) break;
    }
    covered.push(from);
  }
  const start = Math.max(now - 3600e3, ...covered);
  const win = events.filter(e => e.ts >= start);
  const mins = Math.max(1, (now - start) / 60000);
  const sum = (a) => a.reduce((s, e) => s + e.usd, 0);
  const L = win.filter(e => e.side === 'long'), S = win.filter(e => e.side === 'short');
  const big = win.slice().sort((a, b) => b.usd - a.usd)[0] || null;
  return { mins, longUsd: sum(L), shortUsd: sum(S), n: win.length, big, perHour: sum(win) / (mins / 60) };
}
async function loadAll() {
  for (const k of Object.keys(SRC)) delete SRC[k];
  const R = {};
  const jobs = {
    c15: () => candles('c15', 900, 15, '15m'),
    c1h: () => candles('c1h', 3600, 60, '1H'),
    c1d: () => candles('c1d', 86400, 1440, '1D'),
    cbTick: () => safe('cbTick', async () => { const j = await getJSON(`${CB}/products/BTC-USD/ticker`); return { price: +j.price, time: j.time }; }),
    cbStats: () => safe('cbStats', async () => { const j = await getJSON(`${CB}/products/BTC-USD/stats`); return { open: +j.open, high: +j.high, low: +j.low, last: +j.last, vol: +j.volume }; }),
    krTick: () => safe('krTick', async () => { const j = await getJSON('https://api.kraken.com/0/public/Ticker?pair=XBTUSD'); const k = Object.keys(j.result)[0]; return { price: +j.result[k].c[0] }; }),
    okTick: () => safe('okTick', async () => { const [d] = await okx('/market/ticker?instId=BTC-USDT-SWAP'); return { price: +d.last, open24: +d.open24h, vol24: +d.volCcy24h }; }),
    okFund: () => safe('okFund', async () => { const [d] = await okx('/public/funding-rate?instId=BTC-USDT-SWAP'); return { rate: +d.fundingRate, next: +d.fundingTime }; }),
    okFundH: () => safe('okFundH', async () => (await okx('/public/funding-rate-history?instId=BTC-USDT-SWAP&limit=30')).map(x => +x.realizedRate || +x.fundingRate)),
    okOI: () => safe('okOI', async () => { const [a] = await okx('/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP'); const [b] = await okx('/public/open-interest?instType=SWAP&instId=BTC-USD-SWAP'); return { usd: +a.oiUsd + +b.oiUsd, btc: +a.oiCcy + +b.oiCcy }; }),
    liq: () => safe('liq', liquidations),
    hl: () => safe('hl', async () => { const j = await getJSON('https://api.hyperliquid.xyz/info', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'metaAndAssetCtxs' }) }); const i = j[0].universe.findIndex(u => u.name === 'BTC'); const c = j[1][i]; return { fund1h: +c.funding, oiBtc: +c.openInterest, mark: +c.markPx, vol: +c.dayNtlVlm, prem: +c.premium }; }),
    bfx: () => safe('bfx', async () => { const j = await getJSON('https://api-pub.bitfinex.com/v2/status/deriv?keys=tBTCF0:USTF0'); const r = j[0]; return { oiBtc: +r[18], mark: +r[15] }; }),
    bfxPos: () => safe('bfxPos', async () => { const l = await getJSON('https://api-pub.bitfinex.com/v2/stats1/pos.size:1m:tBTCUSD:long/last'); const s = await getJSON('https://api-pub.bitfinex.com/v2/stats1/pos.size:1m:tBTCUSD:short/last'); return { long: +l[1], short: +s[1] }; }),
    dydx: () => safe('dydx', async () => { const j = await getJSON('https://indexer.dydx.trade/v4/candles/perpetualMarkets/BTC-USD?resolution=1HOUR&limit=30'); const a = j.candles.map(c => ({ t: Date.parse(c.startedAt), oi: +c.startingOpenInterest, o: +c.open })).filter(c => isNum(c.oi)).sort((x, y) => x.t - y.t); if (a.length < 6) throw new Error('short history'); return a; }),
    cg: () => (async () => {
      const t0 = performance.now();
      try { const j = (await getJSON('https://api.coingecko.com/api/v3/global')).data; const v = { btc: j.market_cap_percentage.btc, eth: j.market_cap_percentage.eth, cap: j.total_market_cap.usd, capChg: j.market_cap_change_percentage_24h_usd, src: 'CoinGecko' }; if (!isNum(v.btc)) throw 0; SRC.cg = { ok: true, ms: Math.round(performance.now() - t0), via: 'CoinGecko' }; return v; } catch (e1) {
        try { const j = await getJSON('https://api.coinpaprika.com/v1/global'); const v = { btc: j.bitcoin_dominance_percentage, eth: null, cap: j.market_cap_usd, capChg: j.market_cap_change_24h, src: 'CoinPaprika' }; if (!isNum(v.btc)) throw 0; SRC.cg = { ok: true, ms: Math.round(performance.now() - t0), via: 'CoinPaprika (CoinGecko failed)' }; return v; } catch (e2) { SRC.cg = { ok: false, err: 'CoinGecko and CoinPaprika failed' }; return null; } }
    })(),
    fng: () => safe('fng', async () => { const j = await getJSON('https://api.alternative.me/fng/'); const d = j.data[0]; return { v: +d.value, cls: d.value_classification }; }),
  };
  await Promise.all(Object.entries(jobs).map(async ([k, f]) => { try { R[k] = await f(); } catch (e) { R[k] = null; } }));
  return R;
}

/* ---------- analysis ---------- */
function analyze(R) {
  const A = { now: Date.now() };
  const c1h = R.c1h && R.c1h.data, c15 = R.c15 && R.c15.data, c1d = R.c1d && R.c1d.data;
  // price
  const cands = [R.cbTick && R.cbTick.price, R.krTick && R.krTick.price, c1h && last(c1h).c, R.okTick && R.okTick.price].filter(isNum);
  A.price = R.cbTick && isNum(R.cbTick.price) ? R.cbTick.price : (R.krTick ? R.krTick.price : (c1h ? last(c1h).c : null));
  A.priceSrc = R.cbTick ? 'Coinbase' : R.krTick ? 'Kraken' : c1h ? R.c1h.src + ' candles' : null;
  if (R.cbStats && isNum(R.cbStats.open)) { A.chg24 = (A.price / R.cbStats.open - 1) * 100; A.hi24 = R.cbStats.high; A.lo24 = R.cbStats.low; A.vol24 = R.cbStats.vol; }
  else if (c1h && c1h.length > 25 && A.price) { const w = c1h.slice(-24); A.chg24 = (A.price / w[0].o - 1) * 100; A.hi24 = Math.max(...w.map(c => c.h)); A.lo24 = Math.min(...w.map(c => c.l)); A.chgNote = 'from hourly candles'; }
  if (c1d && c1d.length > 32) { const v = c1d.slice(-31, -1).map(c => c.v).filter(isNum); if (v.length > 20 && isNum(A.vol24)) { A.volAvg = v.reduce((a, b) => a + b, 0) / v.length; A.volRatio = A.vol24 / A.volAvg; } }

  // ---- volatility
  const V = { items: [] };
  if (c15 && c15.length > 200) {
    const r = logRets(c15); const rec = r.slice(-16), base = r.slice(-16 - 270, -16); const sr = stdev(rec), sb = stdev(base);
    if (sr && sb) { V.rv4 = sr * Math.sqrt(35040) * 100; V.rvBase = sb * Math.sqrt(35040) * 100; V.ratio4 = sr / sb; V.items.push(V.ratio4); }
  }
  if (c1h && c1h.length > 120) {
    const r = logRets(c1h); const sr = stdev(r.slice(-24)), sb = stdev(r.slice(-24 - 250, -24));
    if (sr && sb) { V.ratio24 = sr / sb; V.items.push(V.ratio24); }
    const at = atr(c1h, 14); const aNow = last(at); const aTyp = median(at.slice(-250).filter(isNum));
    if (aNow && aTyp) { V.atrNow = aNow; V.atrTyp = aTyp; V.atrRatio = aNow / aTyp; V.items.push(V.atrRatio); }
    const w = c1h.slice(-24); V.range24 = (Math.max(...w.map(c => c.h)) / Math.min(...w.map(c => c.l)) - 1) * 100;
  }
  if (c1d && c1d.length > 32 && isNum(V.range24)) { const rg = c1d.slice(-31, -1).map(c => (c.h / c.l - 1) * 100); V.rangeTyp = median(rg); if (V.rangeTyp) { V.rangeRatio = V.range24 / V.rangeTyp; V.items.push(V.rangeRatio); } }
  if (V.items.length) { V.mean = V.items.reduce((a, b) => a + b, 0) / V.items.length; V.score = clamp((V.mean - 0.8) / 1.7, 0, 1); V.label = V.mean < 0.8 ? 'Quiet' : V.mean < 1.25 ? 'Normal' : V.mean < 1.75 ? 'Elevated' : 'Spike'; V.cls = V.mean < 0.8 ? 'te' : V.mean < 1.25 ? 'up' : V.mean < 1.75 ? 'am' : 'dn'; } else V.na = true;
  A.vol = V;

  // ---- funding
  const F = { v: [] };
  if (R.okFund) { F.ok8 = R.okFund.rate; F.v.push(F.ok8); }
  if (R.hl) { F.hl8 = R.hl.fund1h * 8; F.v.push(F.hl8); }
  if (R.okFundH && R.okFundH.length > 5) { const h = R.okFundH.filter(isNum); F.hist = h.reduce((a, b) => a + b, 0) / h.length; F.histN = h.length; if (isNum(F.ok8)) F.rank = h.filter(x => x <= F.ok8).length / h.length * 100; }
  if (R.bfxPos && R.bfxPos.long + R.bfxPos.short > 0) F.bfxLong = R.bfxPos.long / (R.bfxPos.long + R.bfxPos.short) * 100;
  if (F.v.length) { F.mean = F.v.reduce((a, b) => a + b, 0) / F.v.length; const mx = Math.max(...F.v.map(Math.abs)); F.score = clamp(mx / 0.0005, 0, 1); const m = Math.abs(F.mean);
    F.label = m >= 0.0005 ? 'Extreme' : m >= 0.0002 ? 'Stretched' : m >= 0.00005 ? 'Normal' : 'Flat'; F.cls = m >= 0.0005 ? 'dn' : m >= 0.0002 ? 'am' : m >= 0.00005 ? 'up' : 'te';
    F.who = F.mean > 0 ? 'longs pay shorts' : 'shorts pay longs'; F.crowd = F.mean > 0 ? 'longs' : 'shorts'; F.ann = F.mean * 3 * 365 * 100; } else F.na = true;
  A.fund = F;

  // ---- liquidations
  const Lq = R.liq; const LQ = {};
  if (Lq) { Object.assign(LQ, Lq); LQ.total = Lq.longUsd + Lq.shortUsd; const ph = Lq.perHour; LQ.score = clamp(Math.log10(Math.max(ph, 1e5) / 1e6) / Math.log10(20), 0, 1); LQ.label = ph < 1e6 ? 'Quiet' : ph < 5e6 ? 'Active' : ph < 2e7 ? 'Hot' : 'Cascade'; LQ.cls = ph < 1e6 ? 'te' : ph < 5e6 ? 'up' : ph < 2e7 ? 'am' : 'dn'; LQ.dom = LQ.total < 1 ? null : LQ.longUsd > 2 * LQ.shortUsd ? 'long' : LQ.shortUsd > 2 * LQ.longUsd ? 'short' : 'mixed'; } else LQ.na = true;
  A.liq = LQ;

  // ---- open interest
  const O = { venues: {} };
  const px = A.price;
  if (R.okOI) O.venues.OKX = R.okOI.usd;
  if (R.hl) O.venues.Hyperliquid = R.hl.oiBtc * R.hl.mark;
  if (R.bfx && isNum(px)) O.venues.Bitfinex = R.bfx.oiBtc * (R.bfx.mark || px);
  Object.keys(O.venues).forEach(k => { if (!isNum(O.venues[k])) delete O.venues[k]; });
  O.total = Object.values(O.venues).reduce((a, b) => a + b, 0); O.nVen = Object.keys(O.venues).length;
  // session snapshots
  try {
    const key = 'bpr_oi_v1'; let snaps = JSON.parse(localStorage.getItem(key) || '[]').filter(s => s && s.t > A.now - 6 * 3600e3 && s.t < A.now);
    const cmp = snaps.find(s => A.now - s.t >= 4 * 60e3 && A.now - s.t <= 3 * 3600e3);
    if (cmp && O.nVen) { const ks = Object.keys(O.venues).filter(k => isNum(cmp.v[k])); if (ks.length) { const a = ks.reduce((s, k) => s + O.venues[k], 0), b = ks.reduce((s, k) => s + cmp.v[k], 0); O.sess = { chg: (a / b - 1) * 100, mins: (A.now - cmp.t) / 60000, ven: ks.join(' + ') }; if (isNum(cmp.p) && isNum(px)) O.sess.pchg = (px / cmp.p - 1) * 100; } }
    if (O.nVen) { snaps.push({ t: A.now, v: O.venues, p: px }); localStorage.setItem(key, JSON.stringify(snaps.slice(-120))); }
  } catch (e) { /* storage blocked: skip */ }
  if (R.dydx) { const d = R.dydx; const nowOI = last(d).oi; const g = (n) => d.length > n ? (nowOI / d[d.length - 1 - n].oi - 1) * 100 : null; O.d1 = g(1); O.d4 = g(4); O.d24 = g(24); O.dNow = nowOI; O.dp4 = d.length > 4 && isNum(px) ? (px / d[d.length - 5].o - 1) * 100 : null; }
  const os = [];
  if (O.sess && O.sess.mins >= 10) os.push(clamp(Math.abs(O.sess.chg) / (3 * O.sess.mins / 60), 0, 1));
  if (isNum(O.d4)) os.push(clamp(Math.abs(O.d4) / 10, 0, 1));
  if (isNum(O.d1)) os.push(clamp(Math.abs(O.d1) / 4, 0, 1));
  if (os.length) { O.score = os.reduce((a, b) => a + b, 0) / os.length; const dir = (isNum(O.d4) ? O.d4 : (O.sess ? O.sess.chg : 0)); O.dir = dir > 0 ? 'building' : 'draining'; O.label = O.score < 0.25 ? 'Stable' : O.score < 0.6 ? 'Shifting' : (dir > 0 ? 'Surging' : 'Draining'); O.cls = O.score < 0.25 ? 'te' : O.score < 0.6 ? 'am' : 'dn'; } else if (O.nVen) { O.label = 'Building history'; O.cls = 'flat'; O.score = null; } else O.na = true;
  A.oi = O;

  // ---- vulnerability total
  const comps = [['vol', V, 0.35], ['fund', F, 0.2], ['liq', LQ, 0.25], ['oi', O, 0.2]].filter(([, o]) => isNum(o.score));
  if (comps.length) { const wsum = comps.reduce((s, c) => s + c[2], 0); A.vuln = Math.round(comps.reduce((s, c) => s + c[1].score * c[2], 0) / wsum * 100); A.vulnN = comps.length; A.vulnLabel = A.vuln < 25 ? 'Calm' : A.vuln < 50 ? 'Watchful' : A.vuln < 75 ? 'Fragile' : 'Danger zone'; A.vulnCls = A.vuln < 25 ? 'te' : A.vuln < 50 ? 'up' : A.vuln < 75 ? 'am' : 'dn'; A.drivers = comps.filter(c => c[1].score >= 0.35).sort((a, b) => b[1].score - a[1].score).map(c => c[0]); }

  // ---- swing
  const S = {};
  if (c1h && c1h.length > 205) {
    const cl = c1h.map(c => c.c); S.e = { 9: last(ema(cl, 9)), 21: last(ema(cl, 21)), 50: last(ema(cl, 50)), 200: last(ema(cl, 200)) };
    const p = A.price || last(cl); const st = [p > S.e[9], S.e[9] > S.e[21], S.e[21] > S.e[50], S.e[50] > S.e[200]].map(x => x ? 1 : -1);
    S.stack1h = st.reduce((a, b) => a + b, 0) / 4;
    S.macd = macdHist(cl); S.rsi1h = rsi(cl); S.st1h = stoch(c1h);
    const roc = (n) => p / cl[cl.length - 1 - n] - 1; S.roc1 = roc(1) * 100; S.roc4 = roc(4) * 100; S.roc24 = roc(24) * 100;
    const c4 = aggregate(c1h, 4 * 3600e3); S.rsi4h = rsi(c4.map(c => c.c));
  }
  if (c15 && c15.length > 60) { const cl = c15.map(c => c.c); const p = A.price || last(cl); S.e15 = { 9: last(ema(cl, 9)), 21: last(ema(cl, 21)), 50: last(ema(cl, 50)) }; const st = [p > S.e15[9], S.e15[9] > S.e15[21], S.e15[21] > S.e15[50]].map(x => x ? 1 : -1); S.stack15 = st.reduce((a, b) => a + b, 0) / 3; S.rsi15 = rsi(cl); S.st15 = stoch(c15); }
  if (c1d && c1d.length > 30) S.rsi1d = rsi(c1d.map(c => c.c));
  const tr = [], mo = [];
  if (isNum(S.stack1h)) tr.push([S.stack1h, 0.6]); if (isNum(S.stack15)) tr.push([S.stack15, 0.4]);
  S.trend = tr.length ? tr.reduce((s, x) => s + x[0] * x[1], 0) / tr.reduce((s, x) => s + x[1], 0) : null;
  if (isNum(S.roc1)) { mo.push(clamp(S.roc1 / 1, -1, 1), clamp(S.roc4 / 2, -1, 1), clamp(S.roc24 / 4, -1, 1)); if (S.macd) mo.push(clamp(S.macd.hist / (A.price * 0.001), -1, 1)); }
  S.mom = mo.length ? mo.reduce((a, b) => a + b, 0) / mo.length : null;
  const sc = [S.trend, S.mom].filter(isNum);
  if (sc.length) { S.score = Math.round(sc.reduce((a, b) => a + b, 0) / sc.length * 100); S.label = S.score >= 60 ? 'Strong up' : S.score >= 25 ? 'Leaning up' : S.score > -25 ? 'Mixed' : S.score > -60 ? 'Leaning down' : 'Strong down'; S.cls = S.score >= 25 ? 'up' : S.score > -25 ? 'am' : 'dn'; }
  const rs = [S.rsi15, S.rsi1h, S.rsi4h].filter(isNum); const stk = [S.st15 && S.st15.k, S.st1h && S.st1h.k].filter(isNum);
  if (rs.length) { const ob = rs.filter(x => x >= 70).length + stk.filter(x => x >= 80).length, os2 = rs.filter(x => x <= 30).length + stk.filter(x => x <= 20).length; S.stretch = ob > os2 && ob >= 1 ? 'overbought' : os2 > ob && os2 >= 1 ? 'oversold' : 'neutral'; S.stretchN = Math.max(ob, os2); }
  A.swing = S;

  A.levels = (c1h && c1d && A.price) ? buildLevels(A.price, c1h, c1d) : null;
  // venues
  A.venues = [R.cbTick && ['Coinbase spot', R.cbTick.price], R.krTick && ['Kraken spot', R.krTick.price], R.okTick && ['OKX perpetual', R.okTick.price], R.hl && ['Hyperliquid perp', R.hl.mark]].filter(Boolean);
  A.dom = R.cg; A.fng = R.fng; A.hl = R.hl; A.okTick = R.okTick; A.c1h = c1h; A.R = R;
  return A;
}

/* ---------- rendering helpers ---------- */
const tile = (title, pillTxt, pillCls, body, wide) => `<article class="glass tile${wide ? ' wide' : ''}"><div class="t-h"><h3>${title}</h3>${pillTxt ? `<span class="pill glow ${pillCls}">${pillTxt}</span>` : ''}</div>${body}</article>`;
const na = (why) => `<div class="na">Unavailable right now${why ? ' — ' + why : ''}. No numbers are shown rather than guessing.</div>`;
const meter = (p, color) => `<div class="meter"><i style="width:${clamp(p, 0, 1) * 100}%;background:${color}"></i></div>`;
const col = { up: 'var(--up)', dn: 'var(--dn)', am: 'var(--amb)', te: 'var(--teal)', vi: 'var(--vio)', flat: 'var(--mut)' };
const bimeter = (v, scale, cls) => { const x = clamp(v / scale, -1, 1); const pos = 50 + x * 50; const l = Math.min(50, pos), w = Math.abs(pos - 50); return `<div class="meter bi"><i style="left:${l}%;width:${w}%;background:${col[cls]}"></i><span class="dot" style="left:${pos}%;color:${col[cls]}"></span></div>`; };
const zmeter = (v, cls) => `<div class="meter zones rsi"><span class="dot" style="left:${clamp(v, 0, 100)}%;color:${col[cls]}"></span></div>`;
const rows = (a) => `<div class="rows">${a.filter(Boolean).map(([k, v]) => `<span>${k}</span><span>${v}</span>`).join('')}</div>`;
const rsiCls = (v) => v >= 70 ? 'dn' : v <= 30 ? 'up' : v >= 60 ? 'am' : v <= 40 ? 'te' : 'flat';
const rsiWord = (v) => v >= 70 ? 'overbought' : v <= 30 ? 'oversold' : v >= 60 ? 'warm' : v <= 40 ? 'cool' : 'neutral';

function mkGauge(el, kind) {
  const arc = (a0, a1, c) => { const p = (a) => [100 + 80 * Math.cos(Math.PI - a * Math.PI), 100 - 80 * Math.sin(Math.PI - a * Math.PI)]; const [x0, y0] = p(a0), [x1, y1] = p(a1); return `<path d="M${x0.toFixed(1)} ${y0.toFixed(1)} A80 80 0 0 1 ${x1.toFixed(1)} ${y1.toFixed(1)}" stroke="${c}" stroke-width="14" fill="none" stroke-linecap="butt" opacity=".9"/>`; };
  const cols = kind === 'swing' ? ['#ff5470', '#ff8a5c', '#7d8aa5', '#6fe3a2', '#34e8a0'] : ['#2fe0b8', '#7be85a', '#ffb43d', '#ff8a3d', '#ff5470'];
  const segs = cols.map((c, i) => arc(i / 5 + 0.006, (i + 1) / 5 - 0.006, c)).join('');
  el.innerHTML = `<svg class="gauge" viewBox="0 0 200 128" role="img"><g>${segs}</g><g class="needle" style="transform:rotate(-90deg)"><path d="M100 100 L97 40 L100 22 L103 40 Z" fill="#fff"/></g><circle cx="100" cy="100" r="8" fill="#0b1220" stroke="#fff" stroke-width="3"/></svg><div class="g-val" data-v>--</div><div class="g-lab" data-l>unavailable</div>`;
  return (value, text, label, cls) => {
    const needle = el.querySelector('.needle'); const v = el.querySelector('[data-v]'), l = el.querySelector('[data-l]');
    if (!isNum(value)) { v.textContent = '--'; l.textContent = 'unavailable'; l.className = 'g-lab flat'; return; }
    const f = kind === 'swing' ? (value + 100) / 200 : value / 100; const deg = -90 + clamp(f, 0, 1) * 180;
    requestAnimationFrame(() => { needle.style.transform = `rotate(${deg}deg)`; });
    v.textContent = text; l.textContent = label; l.className = 'g-lab ' + cls; v.className = 'g-val ' + cls;
  };
}
let gSwing, gVuln;

/* ---------- chart ---------- */
let chartState = null, chartAnimated = false;
function drawChart(A, progress = 1) {
  const cv = $('chart'); const c1h = A && A.c1h; const ctx = cv.getContext('2d'); const dpr = window.devicePixelRatio || 1;
  const W = cv.clientWidth, H = cv.clientHeight; if (cv.width !== W * dpr || cv.height !== H * dpr) { cv.width = W * dpr; cv.height = H * dpr; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, W, H);
  if (!c1h || c1h.length < 60) { ctx.fillStyle = '#97a7bf'; ctx.font = '16px Outfit,system-ui'; ctx.fillText('Chart unavailable — hourly candles could not be loaded.', 16, 40); return; }
  const N = 120; const cl = c1h.map(c => c.c); const e21 = ema(cl, 21), e50 = ema(cl, 50); const from = c1h.length - N;
  const data = c1h.slice(from); const E21 = e21.slice(from), E50 = e50.slice(from);
  const lv = A.levels ? [...A.levels.res.map(x => ({ ...x, r: 1 })), ...A.levels.sup.map(x => ({ ...x, r: 0 }))] : [];
  let lo = Math.min(...data.map(c => c.l)), hi = Math.max(...data.map(c => c.h)); lv.forEach(x => { if (x.p > lo * 0.97 && x.p < hi * 1.03) { lo = Math.min(lo, x.p); hi = Math.max(hi, x.p); } }); const padv = (hi - lo) * 0.06; lo -= padv; hi += padv;
  const L = 8, Rr = 78, T = 12, B = 24; const x = (i) => L + (W - L - Rr) * i / (N - 1), y = (p) => T + (H - T - B) * (1 - (p - lo) / (hi - lo));
  ctx.font = '12px Outfit,system-ui'; ctx.textBaseline = 'middle';
  // grid + y labels
  for (let k = 0; k <= 4; k++) { const p = lo + (hi - lo) * k / 4; const yy = y(p); ctx.strokeStyle = 'rgba(140,180,220,.09)'; ctx.beginPath(); ctx.moveTo(L, yy); ctx.lineTo(W - Rr, yy); ctx.stroke(); ctx.fillStyle = '#6f819c'; ctx.textAlign = 'left'; ctx.fillText(usd(p), W - Rr + 8, yy); }
  ctx.textAlign = 'center'; for (let i = 0; i < N; i += 24) { const d = data[i]; ctx.fillStyle = '#6f819c'; ctx.fillText(fmtDay(d.t), x(i), H - 8); }
  ctx.save(); ctx.beginPath(); ctx.rect(0, 0, L + (W - L) * progress, H); ctx.clip();
  // levels
  lv.forEach(l => { if (l.p < lo || l.p > hi) return; const yy = y(l.p); const c = l.r ? '255,84,112' : '52,232,160'; ctx.setLineDash([6, 5]); ctx.strokeStyle = `rgba(${c},.75)`; ctx.lineWidth = 1.2; ctx.beginPath(); ctx.moveTo(L, yy); ctx.lineTo(W - Rr, yy); ctx.stroke(); ctx.setLineDash([]); ctx.fillStyle = `rgba(${c},1)`; ctx.textAlign = 'left'; ctx.fillText((l.r ? 'R ' : 'S ') + usd(l.p), W - Rr + 8, yy - 9); });
  // price area + line
  const g = ctx.createLinearGradient(0, T, 0, H - B); g.addColorStop(0, 'rgba(92,242,200,.28)'); g.addColorStop(1, 'rgba(92,242,200,0)');
  ctx.beginPath(); data.forEach((c, i) => i ? ctx.lineTo(x(i), y(c.c)) : ctx.moveTo(x(i), y(c.c))); ctx.lineTo(x(N - 1), H - B); ctx.lineTo(x(0), H - B); ctx.closePath(); ctx.fillStyle = g; ctx.fill();
  const line = (arr, color, w) => { ctx.beginPath(); let st = false; arr.forEach((v, i) => { if (v == null) return; st ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v)); st = true; }); ctx.strokeStyle = color; ctx.lineWidth = w; ctx.lineJoin = 'round'; ctx.stroke(); };
  line(E50, '#8b7bff', 1.6); line(E21, '#ffb43d', 1.6); ctx.shadowColor = '#5cf2c8'; ctx.shadowBlur = 10; line(data.map(c => c.c), '#5cf2c8', 2.4); ctx.shadowBlur = 0;
  ctx.restore();
  // last price tag
  const lp = A.price || last(data).c; const yy = y(lp); ctx.fillStyle = '#d6ff3d'; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(W - Rr + 2, yy - 11, Rr - 4, 22, 6) : ctx.rect(W - Rr + 2, yy - 11, Rr - 4, 22); ctx.fill(); ctx.fillStyle = '#0a1000'; ctx.font = '700 13px Outfit,system-ui'; ctx.textAlign = 'center'; ctx.fillText(usd(lp), W - Rr / 2 + 1, yy + 1);
  ctx.fillStyle = '#d6ff3d'; ctx.beginPath(); ctx.arc(x(N - 1), y(last(data).c), 4, 0, 7); ctx.fill();
}
function animateChart(A) { chartState = A; if (chartAnimated || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { drawChart(A, 1); chartAnimated = true; return; } chartAnimated = true; const t0 = performance.now(); const step = (t) => { const p = clamp((t - t0) / 1100, 0, 1); drawChart(A, 1 - Math.pow(1 - p, 3)); if (p < 1) requestAnimationFrame(step); }; requestAnimationFrame(step); }

/* ---------- summary text ---------- */
function summary(A) {
  const out = [];
  if (isNum(A.price)) out.push(`Bitcoin is <b>${usd(A.price)}</b>${isNum(A.chg24) ? `, ${A.chg24 >= 0 ? 'up' : 'down'} ${Math.abs(A.chg24).toFixed(1)}% over 24 hours` : ''}.`); else out.push('Bitcoin’s price is <b>unavailable</b> right now.');
  const S = A.swing;
  if (isNum(S.score)) {
    let t = `Swing direction is <b>${S.label.toLowerCase()}</b> (trend and momentum ${isNum(S.trend) && isNum(S.mom) && Math.sign(S.trend) !== Math.sign(S.mom) && Math.abs(S.trend) > .15 && Math.abs(S.mom) > .15 ? 'disagree' : 'mostly agree'})`;
    if (S.stretch === 'oversold') t += ', but it looks stretched to the downside, so a bounce is possible';
    else if (S.stretch === 'overbought') t += ', but it looks stretched to the upside, so a pullback is possible';
    out.push(t + '.');
  } else out.push('Swing direction is <b>unavailable</b>.');
  if (isNum(A.vuln)) {
    const txt = { vol: () => `price swings are ${num(A.vol.mean, 1)}× their normal size`, fund: () => `${A.fund.crowd} are crowded (funding ${pct(A.fund.mean * 100, 4)} per 8h)`, liq: () => `${usdS(A.liq.total)} of leveraged positions were force-closed on OKX in the last ${Math.round(A.liq.mins)} min`, oi: () => `open interest is ${A.oi.dir}` };
    const dr = (A.drivers || []).slice(0, 2).map(k => txt[k]());
    out.push(`Vulnerability is <b>${A.vulnLabel.toLowerCase()}</b> (${A.vuln}/100)${dr.length ? ' because ' + dr.join(' and ') : ' and nothing is flashing red'}${A.vulnN < 4 ? ` — only ${A.vulnN} of 4 checks had data` : ''}.`);
  } else out.push('Vulnerability is <b>unavailable</b>.');
  if (A.levels && (A.levels.sup[0] || A.levels.res[0])) out.push(`Nearest ${A.levels.sup[0] ? 'support ' + usd(A.levels.sup[0].p) : ''}${A.levels.sup[0] && A.levels.res[0] ? ' and ' : ''}${A.levels.res[0] ? 'resistance ' + usd(A.levels.res[0].p) : ''}.`);
  return out.join(' ');
}

/* ---------- panels ---------- */
function panelVuln(A) {
  const V = A.vol, F = A.fund, Q = A.liq, O = A.oi; const h = [];
  // volatility
  h.push(tile('Volatility spike', V.na ? 'unavailable' : V.label, V.na ? 'flat' : V.cls, V.na ? na('candles could not be loaded') : `
    <div class="big-v ${V.cls}">${num(V.mean, 2)}×<small>vs normal</small></div>
    <div class="why">How big recent price swings are compared with the last few days. Above 1.75× is a spike.</div>${meter(V.score, col[V.cls])}
    ${rows([
      isNum(V.rv4) && ['Last 4h realized volatility (yearly pace)', `${num(V.rv4, 0)}% vs ${num(V.rvBase, 0)}% normal · ${num(V.ratio4, 2)}×`],
      isNum(V.ratio24) && ['Last 24h hourly swings vs prior 11 days', num(V.ratio24, 2) + '×'],
      isNum(V.atrNow) && ['Typical hourly move (ATR 14)', `${usd(V.atrNow)} vs ${usd(V.atrTyp)} normal · ${num(V.atrRatio, 2)}×`],
      isNum(V.rangeRatio) && ['24h high-to-low range', `${num(V.range24, 1)}% vs ${num(V.rangeTyp, 1)}% typical day · ${num(V.rangeRatio, 2)}×`],
    ])}`));
  // liquidation
  h.push(tile('Liquidation heat', Q.na ? 'unavailable' : Q.label, Q.na ? 'flat' : Q.cls, Q.na ? na('OKX liquidation feed failed') : `
    <div class="big-v ${Q.cls}">${usdS(Q.total)}<small>force-closed in last ${Math.round(Q.mins)} min</small></div>
    <div class="why">Real forced liquidations (leveraged traders wiped out) from OKX’s public BTC perpetual feed. Not a proxy. Other exchanges are not included.</div>${meter(Q.score, col[Q.cls])}
    ${rows([['Longs wiped out (forced sells)', `<span class="dn">${usdS(Q.longUsd)}</span>`], ['Shorts wiped out (forced buys)', `<span class="up">${usdS(Q.shortUsd)}</span>`], ['Pace', usdS(Q.perHour) + ' per hour'], Q.big && ['Biggest single liquidation', `${usdS(Q.big.usd)} (${Q.big.side}) at ${fmtPT(Q.big.ts, true).replace(/^[A-Za-z]+ \d+, /, '')}`], ['Reading', Q.dom === 'long' ? 'Mostly longs getting flushed' : Q.dom === 'short' ? 'Mostly shorts getting squeezed' : Q.dom === 'mixed' ? 'Both sides getting hit' : 'Almost nothing forced out']])}`));
  // funding
  h.push(tile('Funding rate', F.na ? 'unavailable' : F.label, F.na ? 'flat' : F.cls, F.na ? na('OKX and Hyperliquid funding both failed') : `
    <div class="big-v ${F.mean > 0 ? 'up' : F.mean < 0 ? 'dn' : 'flat'}">${pct(F.mean * 100, 4)}<small>per 8 hours · ${F.who}</small></div>
    <div class="why">The fee longs and shorts pay each other. A big number means one side is crowded and a sudden move against them can snowball. About +0.01% is normal.</div>${meter(F.score, col[F.cls])}
    ${rows([
      isNum(F.ok8) && ['OKX perpetual', pct(F.ok8 * 100, 4)], isNum(F.hl8) && ['Hyperliquid (hourly ×8)', pct(F.hl8 * 100, 4)],
      ['Yearly pace', pct(F.ann, 1)],
      isNum(F.hist) && [`OKX average, last ${Math.round(F.histN / 3)} days`, pct(F.hist * 100, 4)],
      isNum(F.rank) && ['Today vs that history', `higher than ${Math.round(F.rank)}% of readings`],
      isNum(F.bfxLong) && ['Bitfinex margin traders long', num(F.bfxLong, 1) + '% (usually lopsided long)'],
      ['Reading', F.label === 'Flat' || F.label === 'Normal' ? 'No crowding signal' : `${F.crowd[0].toUpperCase() + F.crowd.slice(1)} crowded — ${F.crowd === 'longs' ? 'drop' : 'squeeze'} risk`]])}`));
  // OI
  h.push(tile('Open interest shift', O.na ? 'unavailable' : O.label, O.na ? 'flat' : O.cls, O.na ? na('no open-interest source responded') : `
    <div class="big-v">${usdS(O.total)}<small>open across ${Object.keys(O.venues).join(', ')}</small></div>
    <div class="why">Open interest is how much money is riding on open leveraged bets. A fast jump or drop means leverage is being added or flushed out.</div>${isNum(O.score) ? meter(O.score, col[O.cls]) : ''}
    ${rows([
      ...Object.entries(O.venues).map(([k, v]) => [k, usdS(v)]),
      O.sess ? ['Change since ' + Math.round(O.sess.mins) + ' min ago (this browser)', `<span class="${sgnCls(O.sess.chg)}">${pct(O.sess.chg, 2)}</span>`] : ['Change since you opened this page', 'needs a few minutes of history'],
      isNum(O.d1) && ['dYdX venue · vs 1h ago', `<span class="${sgnCls(O.d1)}">${pct(O.d1, 1)}</span>`], isNum(O.d4) && ['dYdX venue · vs 4h ago', `<span class="${sgnCls(O.d4)}">${pct(O.d4, 1)}</span>`], isNum(O.d24) && ['dYdX venue · vs 24h ago', `<span class="${sgnCls(O.d24)}">${pct(O.d24, 1)}</span>`],
      isNum(O.d4) && isNum(O.dp4) && ['4h story', O.d4 > 0.5 && O.dp4 > 0 ? 'Price up + more leverage = fresh longs' : O.d4 > 0.5 && O.dp4 < 0 ? 'Price down + more leverage = fresh shorts' : O.d4 < -0.5 && O.dp4 > 0 ? 'Price up + less leverage = shorts closing' : O.d4 < -0.5 && O.dp4 < 0 ? 'Price down + less leverage = longs closing' : 'Little change'],
    ])}<div class="why" style="margin:8px 0 0">The dYdX history is a small single venue (hourly). The all-venue change builds up from refreshes while this page is open and is saved in your browser only.</div>`));
  $('pVuln').innerHTML = h.join('');
}

function panelMarket(A) {
  const h = []; const hl = A.hl;
  h.push(tile('Price &amp; volume', isNum(A.chg24) ? pct(A.chg24, 2) + ' 24h' : '', sgnCls(A.chg24), !isNum(A.price) ? na('price feeds failed') : `
    <div class="big-v">${usd(A.price, 2)}<small>${A.priceSrc}</small></div>
    ${rows([isNum(A.hi24) && ['24h high', usd(A.hi24)], isNum(A.lo24) && ['24h low', usd(A.lo24)],
      isNum(A.vol24) && ['24h volume (Coinbase spot)', `${Math.round(A.vol24).toLocaleString()} BTC · ${usdS(A.vol24 * A.price)}`],
      isNum(A.volRatio) && ['Volume vs 30-day average', `${num(A.volRatio, 2)}× ${A.volRatio >= 1.5 ? '(busy)' : A.volRatio <= 0.7 ? '(quiet)' : '(normal)'}`],
      hl && isNum(hl.vol) && ['24h volume (Hyperliquid perp)', usdS(hl.vol)]])}
    <div class="sub">Same price on different exchanges</div>
    ${A.venues.length ? rows(A.venues.map(([n, p]) => [n, `${usd(p, 2)} <span class="mut">(${pct((p / A.price - 1) * 100, 2)})</span>`])) : '<div class="na">unavailable</div>'}`));
  const D = A.dom, G = A.fng;
  h.push(tile('Dominance &amp; mood', D ? '' : 'partly unavailable', 'flat', `
    ${D ? `<div class="big-v">${num(D.btc, 1)}%<small>BTC share of the whole crypto market</small></div>${meter(D.btc / 100, 'var(--lime)')}` : na('CoinGecko and CoinPaprika both failed')}
    ${rows([D && isNum(D.eth) && ['Ethereum share', num(D.eth, 1) + '%'], D && ['Total crypto market cap', usdS(D.cap)], D && isNum(D.capChg) && ['Total market cap, 24h', `<span class="${sgnCls(D.capChg)}">${pct(D.capChg, 2)}</span>`], D && ['Source', D.src]])}
    <div class="sub">Fear &amp; Greed</div>
    ${G ? `<div class="big-v ${G.v <= 25 ? 'dn' : G.v >= 75 ? 'up' : 'am'}">${G.v}<small>${G.cls} (0 = max fear, 100 = max greed)</small></div>${meter(G.v / 100, G.v <= 25 ? 'var(--dn)' : G.v >= 75 ? 'var(--up)' : 'var(--amb)')}` : '<div class="na">Fear &amp; Greed unavailable</div>'}`));
  // levels
  const Lv = A.levels;
  h.push(tile('Key support &amp; resistance', Lv ? 'from swing highs/lows + daily pivots' : 'unavailable', 'flat', !Lv ? na('needs hourly and daily candles') : `
    <div class="why">Price levels where Bitcoin has turned around before. More “touches” = stronger. Built from hourly and daily swing highs/lows plus yesterday’s pivot points, within 20% of price.</div>
    <div class="ladder">
      ${Lv.res.slice().reverse().map(l => `<div class="lv r"><span class="t dn">RES</span><span class="p">${usd(l.p)}</span><span class="d">${pct((l.p / A.price - 1) * 100, 2)} away</span><span class="w">${l.n >= 3 ? 'strong' : l.n === 2 ? 'medium' : 'light'} · ${l.kinds.slice(0, 2).join(', ')}</span></div>`).join('') || '<div class="na">No resistance within range</div>'}
      <div class="lv now"><span><b>NOW</b></span><span class="p te">${usd(A.price, 0)}</span></div>
      ${Lv.sup.map(l => `<div class="lv s"><span class="t up">SUP</span><span class="p">${usd(l.p)}</span><span class="d">${pct((l.p / A.price - 1) * 100, 2)} away</span><span class="w">${l.n >= 3 ? 'strong' : l.n === 2 ? 'medium' : 'light'} · ${l.kinds.slice(0, 2).join(', ')}</span></div>`).join('') || '<div class="na">No support within range</div>'}
    </div>`, true));
  $('pMarket').innerHTML = h.join('');
}

function panelSwing(A) {
  const S = A.swing, h = []; const px = A.price;
  // trend
  const stack = (S.e && isNum(px)) ? [['Price', px, true], ['EMA 9', S.e[9]], ['EMA 21', S.e[21]], ['EMA 50', S.e[50]], ['EMA 200', S.e[200]]].sort((a, b) => b[1] - a[1]) : null;
  const tl = !isNum(S.trend) ? null : S.trend >= 0.6 ? ['Bullish stack', 'up'] : S.trend >= 0.2 ? ['Leaning bullish', 'up'] : S.trend > -0.2 ? ['Tangled', 'am'] : S.trend > -0.6 ? ['Leaning bearish', 'dn'] : ['Bearish stack', 'dn'];
  h.push(tile('Trend bias (EMA stack)', tl ? tl[0] : 'unavailable', tl ? tl[1] : 'flat', !tl ? na('needs 200+ hourly candles') : `
    <div class="why">Moving averages sorted by price. Bullish = price on top, then fast to slow going down. Bearish = the reverse. Mixed order = no clear trend.</div>
    ${bimeter(S.trend, 1, tl[1])}
    ${stack ? `<div class="stack">${stack.map(s => `<div class="st${s[2] ? ' px' : ''}"><span>${s[0]}${s[2] ? ' (now)' : ''}</span><b>${usd(s[1])}</b></div>`).join('')}</div>` : ''}
    ${rows([['1-hour stack score', isNum(S.stack1h) ? num(S.stack1h * 100, 0) + ' / ±100' : 'n/a'], ['15-minute stack score', isNum(S.stack15) ? num(S.stack15 * 100, 0) + ' / ±100' : 'unavailable'], S.e15 && ['15m EMA 9 / 21 / 50', `${usd(S.e15[9])} / ${usd(S.e15[21])} / ${usd(S.e15[50])}`]])}`));
  // momentum
  const ml = !isNum(S.mom) ? null : S.mom >= 0.5 ? ['Strong up', 'up'] : S.mom >= 0.15 ? ['Up', 'up'] : S.mom > -0.15 ? ['Flat', 'am'] : S.mom > -0.5 ? ['Down', 'dn'] : ['Strong down', 'dn'];
  h.push(tile('Short-term momentum', ml ? ml[0] : 'unavailable', ml ? ml[1] : 'flat', !ml ? na('needs hourly candles') : `
    <div class="why">How fast and in which direction price has moved recently, plus whether the MACD momentum bars are growing or shrinking.</div>
    ${[['Last 1 hour', S.roc1, 1.5], ['Last 4 hours', S.roc4, 3], ['Last 24 hours', S.roc24, 6]].map(([n, v, sc]) => `<div class="rbar"><span>${n}</span>${bimeter(v, sc, sgnCls(v))}<b class="${sgnCls(v)}">${pct(v, 2)}</b></div>`).join('')}
    ${S.macd ? rows([['MACD histogram (1h)', `<span class="${sgnCls(S.macd.hist)}">${S.macd.hist >= 0 ? '+' : ''}${S.macd.hist.toFixed(0)}</span>`], ['Momentum is', (S.macd.hist > S.macd.prev ? 'strengthening' : 'weakening') + (S.macd.hist >= 0 ? ' (above zero)' : ' (below zero)')]]) : ''}`));
  // overbought / oversold
  const rl = [['15 min', S.rsi15], ['1 hour', S.rsi1h], ['4 hour', S.rsi4h], ['Daily', S.rsi1d]];
  const anyR = rl.some(r => isNum(r[1]));
  const sl = S.stretch === 'oversold' ? ['Oversold', 'up'] : S.stretch === 'overbought' ? ['Overbought', 'dn'] : S.stretch === 'neutral' ? ['Not stretched', 'te'] : null;
  h.push(tile('Overbought / oversold', sl ? sl[0] : 'unavailable', sl ? sl[1] : 'flat', !anyR ? na('needs candles') : `
    <div class="why">RSI and stochastic show how stretched a move is. Above 70 (or 80 stochastic) = overbought, a pullback gets likelier. Below 30 (or 20) = oversold, a bounce gets likelier. It’s a stretch gauge, not a prediction.</div>
    <div class="sub">RSI (14)</div>
    ${rl.map(([n, v]) => isNum(v) ? `<div class="rbar"><span>${n}</span>${zmeter(v, rsiCls(v))}<b class="${rsiCls(v)}">${v.toFixed(0)}</b></div>` : `<div class="rbar"><span>${n}</span><span class="mut">unavailable</span><b></b></div>`).join('')}
    <div class="sub">Stochastic (14, 3, 3)</div>
    ${[['15 min', S.st15], ['1 hour', S.st1h]].map(([n, v]) => v && isNum(v.k) ? `<div class="rbar"><span>${n}</span>${zmeter(v.k, v.k >= 80 ? 'dn' : v.k <= 20 ? 'up' : 'flat')}<b class="${v.k >= 80 ? 'dn' : v.k <= 20 ? 'up' : 'flat'}">${v.k.toFixed(0)}</b></div>` : `<div class="rbar"><span>${n}</span><span class="mut">unavailable</span><b></b></div>`).join('')}`, true));
  $('pSwing').innerHTML = h.join('');
}

const SRC_LABELS = [
  ['c15', 'Price candles (15-minute)', 'Volatility, EMA 15m, RSI/Stoch 15m', 'Coinbase Exchange (fallback Kraken, OKX)'],
  ['c1h', 'Price candles (1-hour)', 'Volatility, trend, momentum, RSI/Stoch, levels, chart', 'Coinbase Exchange (fallback Kraken, OKX)'],
  ['c1d', 'Price candles (daily)', 'Typical daily range, volume average, RSI daily, pivots', 'Coinbase Exchange (fallback Kraken, OKX)'],
  ['cbTick', 'Live price', 'Price, hero, all signals', 'Coinbase Exchange ticker'],
  ['cbStats', '24h stats', '24h change, high/low, volume', 'Coinbase Exchange stats'],
  ['krTick', 'Kraken spot price', 'Cross-exchange price check', 'Kraken public ticker'],
  ['okTick', 'OKX perpetual price', 'Cross-exchange price check', 'OKX public market ticker'],
  ['okFund', 'Funding rate (OKX)', 'Funding extremes', 'OKX public funding-rate'],
  ['okFundH', 'Funding history (OKX)', 'Funding vs last ~10 days', 'OKX funding-rate-history'],
  ['hl', 'Funding + open interest + volume (Hyperliquid)', 'Funding, open interest, perp volume', 'Hyperliquid public info API'],
  ['okOI', 'Open interest (OKX)', 'Open interest', 'OKX public open-interest'],
  ['bfx', 'Open interest (Bitfinex)', 'Open interest', 'Bitfinex public derivatives status'],
  ['bfxPos', 'Margin long/short (Bitfinex)', 'Funding panel crowd note', 'Bitfinex public stats'],
  ['dydx', 'Open-interest history (dYdX)', 'Open interest shift 1h/4h/24h', 'dYdX public indexer'],
  ['liq', 'Liquidations (OKX)', 'Liquidation heat — real forced liquidations', 'OKX public liquidation-orders'],
  ['cg', 'BTC dominance', 'Dominance, market cap', 'CoinGecko (fallback CoinPaprika)'],
  ['fng', 'Fear &amp; Greed', 'Market mood', 'alternative.me'],
];
function renderSources() {
  $('srcTable').innerHTML = SRC_LABELS.map(([k, n, feeds, who]) => { const s = SRC[k]; const ok = s && s.ok; return `<div class="srow ${ok ? 'ok' : 'bad'}"><i></i><div><b>${n}</b> <span class="mut">${ok ? 'live' : 'unavailable'}</span><small>${who}${ok && s.via ? ' · used ' + s.via : ''}${!ok && s ? ' · ' + s.err : ''}</small><small>Feeds: ${feeds}</small></div></div>`; }).join('');
  const okN = SRC_LABELS.filter(([k]) => SRC[k] && SRC[k].ok).length;
  $('srcChips').innerHTML = `<span class="chip ${okN === SRC_LABELS.length ? 'ok' : okN > 8 ? 'ok' : 'bad'}"><i></i>${okN} of ${SRC_LABELS.length} data feeds live</span>` + ['Coinbase', 'OKX', 'Hyperliquid', 'Bitfinex', 'dYdX', 'CoinGecko'].map(n => `<span class="chip"><i></i>${n}</span>`).join('');
}

/* ---------- main loop ---------- */
let busy = false, nextAt = Date.now() + REFRESH_MS, lastPrice = null;
async function refresh() {
  if (busy) return; busy = true; $('refreshBtn').disabled = true; $('cdText').textContent = 'refreshing…';
  const started = Date.now(); nextAt = started + REFRESH_MS;
  try {
    const R = await loadAll(); const A = analyze(R); window.__PULSE = { A: { price: A.price, chg24: A.chg24, vuln: A.vuln, swing: A.swing && { score: A.swing.score, label: A.swing.label, stretch: A.swing.stretch }, vol: A.vol && { mean: A.vol.mean, label: A.vol.label }, fund: A.fund && { mean: A.fund.mean, label: A.fund.label }, liq: A.liq && { total: A.liq.total, mins: A.liq.mins, label: A.liq.label }, oi: A.oi && { total: A.oi.total, label: A.oi.label } }, SRC };
    $('summary').innerHTML = summary(A);
    const hp = $('heroPrice'); hp.textContent = isNum(A.price) ? usd(A.price, 0) : 'unavailable'; if (lastPrice != null && A.price !== lastPrice) { hp.classList.remove('flash'); void hp.offsetWidth; hp.classList.add('flash'); } lastPrice = A.price;
    const hc = $('heroChg'); hc.textContent = isNum(A.chg24) ? pct(A.chg24, 2) + ' · 24h' : '24h change unavailable'; hc.className = 'chg ' + sgnCls(A.chg24);
    const S = A.swing; gSwing(isNum(S.score) ? S.score : null, (S.score > 0 ? '+' : '') + S.score, S.label + (S.stretch && S.stretch !== 'neutral' ? ' · ' + S.stretch : ''), S.cls);
    gVuln(isNum(A.vuln) ? A.vuln : null, String(A.vuln), A.vulnLabel + (A.vulnN < 4 ? ` (${A.vulnN}/4 checks)` : ''), A.vulnCls);
    panelVuln(A); panelMarket(A); panelSwing(A); renderSources(); animateChart(A);
    $('updated').textContent = fmtPT(Date.now());
  } catch (e) { $('summary').textContent = 'Something went wrong while refreshing. Will retry on the next cycle.'; console.error(e); }
  busy = false; $('refreshBtn').disabled = false;
}
function tick() {
  const rem = Math.max(0, nextAt - Date.now()); const s = Math.ceil(rem / 1000);
  $('cd').textContent = s; if (!busy) $('cdText').textContent = `in ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  $('ringFg').style.strokeDashoffset = String(119.4 * (1 - rem / REFRESH_MS));
  if (rem <= 0 && !busy) refresh();
}
window.addEventListener('resize', () => { if (chartState) drawChart(chartState, 1); });
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() >= nextAt) refresh(); });
$('refreshBtn').addEventListener('click', refresh);
gSwing = mkGauge($('gSwing'), 'swing'); gVuln = mkGauge($('gVuln'), 'vuln');
setInterval(tick, 500); refresh();
})();
