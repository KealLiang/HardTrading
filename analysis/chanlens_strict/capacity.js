/* capacity.js —— 带仓位容量的组合模拟（回答"夏普会不会更优"）
 *
 * 为什么还要这个脚本：
 *   stop_scan.js 的等权模型里，每天都是"当天所有在场信号的均值"，
 *   止盈后资金变成闲置的 0 收益，不参与周转 —— 这会系统性低估"赚了就走"。
 *   实盘里止盈释放的是仓位，可以接下一个信号。这里就是补这一块。
 *
 * 模型：
 *   固定资金，最多同时持有 K 只（等权 1/K）。信号按入场日排队，满了就丢弃。
 *   每日：先结算出场（按规则价），再按顺序补仓。净值按日盯市。
 *
 * 参数：KAPPA=5/10/20（同时持仓上限）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.js');
const mean = L.mean, med = L.median, sd = L.sd;

const PP = x => x == null ? '—' : (x > 0 ? '+' : '−') + (100 * Math.abs(x)).toFixed(2) + 'pp';
const PCT = x => x == null ? '—' : (100 * x).toFixed(2) + '%';
const F2 = x => x == null ? '—' : x.toFixed(2);
const tS = a => a.length < 3 ? null : (sd(a) ? mean(a) / (sd(a) / Math.sqrt(a.length)) : null);

const STOCKS = !!process.env.STOCKS;
const PRE = STOCKS ? '_stock' : '';
const SRC = STOCKS ? L.DIR_S : L.DIR_E;
const MAXB = +(process.env.MAXB || 60);
const FEE = 0.001;
const KS = (process.env.KAPPA || '5,10,20').split(',').map(Number);

const file = path.join(__dirname, 'out', 'bt_b23' + PRE + (MAXB !== 20 ? '_x' + MAXB : '') + '.json');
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

function play(p, e, stopPx, tpPct) {
  const last = Math.min(e + MAXB, p.ks.length - 1);
  for (let i = e; i <= last; i++) {
    if (i > e && stopPx > 0 && p.l[i] <= stopPx) return { k: i, px: Math.min(stopPx, p.o[i]), why: 'stop' };
    if (i > e && tpPct && p.h[i] >= p.o[e] * (1 + tpPct)) return { k: i, px: Math.max(p.o[e] * (1 + tpPct), p.o[i]), why: 'tp' };
  }
  return { k: last, px: p.o[last], why: 'time' };
}

const STOPS = [
  { lab: '不设止损', f: z => 0 },
  { lab: 'ZD −8%', f: z => z.zsZD * 0.92 },
  { lab: 'ZD −5%', f: z => z.zsZD * 0.95 },
  { lab: 'ZD', f: z => z.zsZD },
  { lab: 'ZG', f: z => z.zsZG },
];
const TPS = [{ lab: '不止盈', f: null }, { lab: '止盈 +8%', f: 0.08 }];

/* 建交易：入场日、出场日、入场价、出场价 */
function buildTrades(stopF, tpPct) {
  const out = [];
  for (const z of rows) {
    const p = px(z.code);
    const i0 = p.m.get(z.date);
    if (i0 == null) continue;
    const e = i0 + 1;
    if (e >= p.ks.length - 2) continue;
    const o0 = p.o[e];
    if (!(o0 > 0)) continue;
    const r = play(p, e, stopF(z), tpPct);
    out.push({ code: z.code, e, x: r.k, o0, px: r.px, why: r.why, ret: r.px / o0 - 1 - FEE,
      eDate: p.ks[e].date, xDate: p.ks[r.k].date, camp: z.code });
  }
  out.sort((a, b) => a.eDate < b.eDate ? -1 : a.eDate > b.eDate ? 1 : 0);
  return out;
}

/* 容量模拟 */
function runK(trades, K) {
  /* 完整交易日历：所有涉及标的的日期并集（避免跳过持仓中间的日波动） */
  const codes = new Set(trades.map(t => t.code));
  const dset = new Set();
  for (const c of codes) for (const k of px(c).ks) dset.add(k.date);
  const dates = [...dset].sort();
  const datePos = new Map(dates.map((d, i) => [d, i]));

  let cash = 1, pos = [], peak = 1, mdd = 0, taken = 0, dropped = 0;
  const daily = [];
  let qi = 0;

  for (const d of dates) {
    /* 1) 出场结算 */
    const keep = [];
    for (const h of pos) {
      if (d >= h.xDate) cash += h.w * (h.px / h.o0);
      else keep.push(h);
    }
    pos = keep;

    /* 2) 入场（有空位才接） */
    while (qi < trades.length && trades[qi].eDate <= d) {
      const t = trades[qi];
      if (t.eDate === d && pos.length < K) {
        const navNow = cash + pos.reduce((s, h) => {
          const p = px(h.code), i = p.m.get(d);
          return s + h.w * (i == null ? 1 : p.c[i] / h.o0);
        }, 0);
        const w = navNow / K;
        if (cash + 1e-12 >= w) {
          cash -= w;
          pos.push({ code: t.code, w, o0: t.o0, px: t.px, xDate: t.xDate });
          taken++;
        } else dropped++;
      } else if (t.eDate === d) dropped++;
      qi++;
    }

    /* 3) 盯市 */
    let mv = cash;
    for (const h of pos) {
      const p = px(h.code);
      const i = p.m.get(d);
      mv += h.w * (i == null ? 1 : p.c[i] / h.o0);
    }
    daily.push(mv);
    if (mv > peak) peak = mv;
    const dd = mv / peak - 1;
    if (dd < mdd) mdd = dd;
  }
  const rs = [];
  for (let i = 1; i < daily.length; i++) rs.push(daily[i] / daily[i - 1] - 1);
  const yrs = daily.length / 244;
  const cagr = Math.pow(daily[daily.length - 1], 1 / yrs) - 1;
  const vol = sd(rs) * Math.sqrt(244);
  return { cagr, vol, sharpe: vol ? (cagr - 0.02) / vol : null, mdd, taken, dropped };
}

const lines = [];
const say = s => { lines.push(s); console.log(s); };
say('三买容量模型 · ' + (STOCKS ? '个股' : 'ETF') + ' · 最长 ' + MAXB + ' 日 · 无杠杆');
say('（等权 1/K，满仓丢弃新信号；净值日频盯市；无风险利率 2%）');
say('');
for (const tp of TPS) {
  for (const K of KS) {
    say('----- ' + tp.lab + ' · K=' + K + ' -----');
    say('止损位'.padEnd(14) + '成交/丢弃'.padStart(14) + '年化'.padStart(10) + '波动'.padStart(9) + '夏普'.padStart(8) + '最大回撤'.padStart(11));
    for (const st of STOPS) {
      const tr = buildTrades(st.f, tp.f);
      const r = runK(tr, K);
      say(st.lab.padEnd(14) + (r.taken + '/' + r.dropped).padStart(14) +
        PCT(r.cagr).padStart(10) + PCT(r.vol).padStart(9) + F2(r.sharpe).padStart(8) + PCT(r.mdd).padStart(11));
    }
    say('');
  }
}
fs.writeFileSync(path.join(__dirname, 'out', 'capacity' + PRE + (MAXB !== 60 ? '_x' + MAXB : '') + '.txt'), lines.join('\n'), 'utf8');
