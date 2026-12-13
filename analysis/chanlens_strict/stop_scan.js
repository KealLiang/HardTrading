/* stop_scan.js —— 止损档位扫描 + 日频净值夏普
 *
 * 目的：
 *   1. 各档止损位「从入场价到止损线」到底要跌多少（用户问的"亏损不小"）
 *   2. 止损是否越宽越好（测到 ZD-15% 与完全不止损）
 *   3. 按日频等权组合算夏普 / 最大回撤，回答"夏普会更好吗"
 *
 * 组合口径：每个交易日对所有在场信号等权（1/n），当天收益 = 持仓日收益均值。
 * 入场日收益用 收盘/开盘，出场日收益用 出场价/前收，其余用 收盘/前收。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.js');
const mean = L.mean, med = L.median, sd = L.sd;

const PP = x => x == null ? '—' : (x > 0 ? '+' : '−') + (100 * Math.abs(x)).toFixed(2) + 'pp';
const PCT = x => x == null ? '—' : (100 * x).toFixed(2) + '%';
const F2 = x => x == null ? '—' : x.toFixed(2);
const F3 = x => x == null ? '—' : x.toFixed(3);
const tS = a => a.length < 3 ? null : (sd(a) ? mean(a) / (sd(a) / Math.sqrt(a.length)) : null);

const STOCKS = !!process.env.STOCKS;
const PRE = STOCKS ? '_stock' : '';
const SRC = STOCKS ? L.DIR_S : L.DIR_E;
const MAXB = +(process.env.MAXB || 60);
const FEE = 0.001;

const file = path.join(__dirname, 'out', 'bt_b23' + PRE + '_x' + MAXB + '.json');
if (!fs.existsSync(file)) { console.error('缺 ' + file); process.exit(1); }
const J = JSON.parse(fs.readFileSync(file, 'utf8'));
const rows = J.rows.filter(z => z.lv === 3 && z.gap > 0 && z.zsZG > 0 && z.zsZD > 0);

const cache = {};
function px(code) {
  if (!cache[code]) {
    const ks = L.loadDaily(code, SRC);
    const m = new Map();
    ks.forEach((k, i) => m.set(k.date, i));
    cache[code] = { ks, m, o: ks.map(k => k.o), h: ks.map(k => k.h), l: ks.map(k => k.l), c: ks.map(k => k.c) };
  }
  return cache[code];
}

/* 规则：止损线 + 可选止盈 */
function play(p, e, stopPx, tpPct) {
  const last = Math.min(e + MAXB, p.ks.length - 1);
  for (let i = e; i <= last; i++) {
    if (i > e && p.l[i] <= stopPx) {
      const fill = Math.min(stopPx, p.o[i]);
      /* 同日若开盘已高开到止盈之上，先按止盈算（保守：取开盘价） */
      return { k: i, px: fill, why: 'stop' };
    }
    if (tpPct && i > e && p.h[i] >= p.o[e] * (1 + tpPct)) {
      const fill = Math.max(p.o[e] * (1 + tpPct), p.o[i]);
      return { k: i, px: fill, why: 'tp' };
    }
  }
  const k = Math.min(e + MAXB, p.ks.length - 1);
  return { k, px: p.o[k], why: 'time' };
}

const STOPS = [
  { key: 'none', lab: '不设止损', f: () => 0 },
  { key: 'zd15', lab: 'ZD −15%', f: z => z.zsZD * 0.85 },
  { key: 'zd10', lab: 'ZD −10%', f: z => z.zsZD * 0.90 },
  { key: 'zd8', lab: 'ZD −8%', f: z => z.zsZD * 0.92 },
  { key: 'zd5', lab: 'ZD −5%', f: z => z.zsZD * 0.95 },
  { key: 'zd', lab: 'ZD', f: z => z.zsZD },
  { key: 'zd3', lab: 'ZD +3%（更紧）', f: z => z.zsZD * 1.03 },
  { key: 'zg5', lab: 'ZG −5%', f: z => z.zsZG * 0.95 },
  { key: 'zg', lab: 'ZG（原口径）', f: z => z.zsZG },
];

const TPS = [
  { key: 'none', lab: '不止盈', f: null },
  { key: 'tp8', lab: '止盈 +8%', f: 0.08 },
];

/* 建每笔的持仓区间 */
function build(stopF, tpPct) {
  const trades = [];
  for (const z of rows) {
    const p = px(z.code);
    const i0 = p.m.get(z.date);
    if (i0 == null) continue;
    const e = i0 + 1;
    if (e >= p.ks.length) continue;
    const o0 = p.o[e];
    if (!(o0 > 0)) continue;
    if (tpPct != null && e + 1 > e + MAXB) continue;
    const stopPx = stopF(z);
    const res = stopPx > 0 ? play(p, e, stopPx, tpPct) : playNoStop(p, e, tpPct);
    const ret = res.px / o0 - 1 - FEE;
    /* 入场到止损线的跌幅（正数 = 要跌多少才触发） */
    const riskFrac = stopPx > 0 ? 1 - stopPx / o0 : null;
    trades.push({ code: z.code, eIdx: e, xIdx: res.k, o0, pxOut: res.px, ret, why: res.why, riskFrac, gap: z.gap, exS: z.exS });
  }
  return trades;
}

function playNoStop(p, e, tpPct) {
  const last = Math.min(e + MAXB, p.ks.length - 1);
  if (tpPct) {
    for (let i = e; i <= last; i++) {
      if (i > e && p.h[i] >= p.o[e] * (1 + tpPct)) {
        return { k: i, px: Math.max(p.o[e] * (1 + tpPct), p.o[i]), why: 'tp' };
      }
    }
  }
  return { k: last, px: p.o[last], why: 'time' };
}

/* 日频等权组合净值 */
function equity(trades) {
  /* 收集所有涉及日期 */
  const byDate = new Map(); /* date -> [{code, retOnDate}] */
  const dateIdx = new Map(); /* code -> date list */
  for (const t of trades) {
    const p = px(t.code);
    for (let i = t.eIdx; i <= t.xIdx; i++) {
      const d = p.ks[i].date;
      let r;
      if (i === t.eIdx) r = p.c[i] / t.o0 - 1;
      else if (i === t.xIdx) r = t.pxOut / p.c[i - 1] - 1;
      else r = p.c[i] / p.c[i - 1] - 1;
      if (!byDate.has(d)) byDate.set(d, []);
      byDate.get(d).push(r);
    }
  }
  const dates = [...byDate.keys()].sort();
  const daily = [];
  for (const d of dates) {
    const arr = byDate.get(d);
    daily.push({ d, r: arr.reduce((a, b) => a + b, 0) / arr.length, n: arr.length });
  }
  let nav = 1, peak = 1, mdd = 0;
  for (const x of daily) {
    nav *= (1 + x.r);
    if (nav > peak) peak = nav;
    const dd = nav / peak - 1;
    if (dd < mdd) mdd = dd;
  }
  const rs = daily.map(x => x.r);
  const yrs = daily.length / 244;
  const cagr = Math.pow(nav, 1 / yrs) - 1;
  const vol = sd(rs) * Math.sqrt(244);
  return { n: daily.length, nav, cagr, vol, sharpe: vol ? cagr / vol : null, mdd, days: daily };
}

const lines = [];
const say = s => { lines.push(s); console.log(s); };

say('三买止损档位扫描 · ' + (STOCKS ? '个股' : 'ETF') + ' · n=' + rows.length + ' · 最长 ' + MAXB + ' 日');
say('');

for (const tp of TPS) {
  say('===== ' + tp.lab + ' =====');
  say('止损位'.padEnd(16) + 'n'.padStart(6) + '入场→止损'.padStart(11) + '触发率'.padStart(9) +
    '均值'.padStart(10) + '中位'.padStart(10) + '胜率'.padStart(8) + '盈亏比'.padStart(8) +
    '持有'.padStart(6) + '年化'.padStart(9) + '波动'.padStart(9) + '夏普'.padStart(8) + '回撤'.padStart(9));
  for (const st of STOPS) {
    const tr = build(st.f, tp.f);
    if (tr.length < 100) continue;
    const r = tr.map(x => x.ret);
    const w = r.filter(v => v > 0), l = r.filter(v => v <= 0);
    const risk = tr.map(x => x.riskFrac).filter(v => v != null);
    const hitR = tr.filter(x => x.why === 'stop').length / tr.length;
    const eq = equity(tr);
    say(st.lab.padEnd(16) + String(tr.length).padStart(6) +
      (risk.length ? PCT(mean(risk)).padStart(11) : '—'.padStart(11)) +
      PCT(hitR).padStart(9) + PP(mean(r)).padStart(10) + PP(med(r)).padStart(10) +
      PCT(w.length / r.length).padStart(8) +
      F2((w.length && l.length) ? mean(w) / Math.abs(mean(l)) : null).padStart(8) +
      mean(tr.map(x => x.xIdx - x.eIdx)).toFixed(0).padStart(6) +
      PCT(eq.cagr).padStart(9) + PCT(eq.vol).padStart(9) + F2(eq.sharpe).padStart(8) +
      PCT(eq.mdd).padStart(9));
  }
  say('');
}

/* 参考：固定持有 60 日的组合夏普 */
const hold = rows.map(z => {
  const p = px(z.code); const i0 = p.m.get(z.date); if (i0 == null) return null;
  const e = i0 + 1; if (e >= p.ks.length) return null;
  const o0 = p.o[e];
  return { code: z.code, eIdx: e, xIdx: Math.min(e + MAXB, p.ks.length - 1), o0, pxOut: p.o[Math.min(e + MAXB, p.ks.length - 1)] };
}).filter(Boolean);
const heq = equity(hold);
say('参考：固定持有 60 日  年化 ' + PCT(heq.cagr) + '  波动 ' + PCT(heq.vol) + '  夏普 ' + F3(heq.sharpe) + '  回撤 ' + PCT(heq.mdd));
say('（以上为同信号集等权日频组合，含 0.1% 双边费，未计滑点；分母 244 交易日）');

fs.writeFileSync(path.join(__dirname, 'out', 'stop_scan' + PRE + '.txt'), lines.join('\n'), 'utf8');
