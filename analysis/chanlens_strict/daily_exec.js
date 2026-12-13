/* ==========================================================================
 * daily_exec.js —— 三买「逐日可执行」出场模拟
 *
 * 与 exits.js 的区别：这里不算「事后分组」，只算「入场当时就能写死的规则」。
 * 所有规则逐日机械执行，记录真实成交次数（认知成本）。
 *
 * 用法：STOCKS=1 N=20 node daily_exec.js
 *      N 为最长持有交易日，默认 20
 * ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.js');
const { mean, median, sd, loadDaily, DIR_S, DIR_D } = L;

const STOCKS = process.env.STOCKS === '1';
const N = +(process.env.N || 20);
const FEE = 0.001;            // 单边 0.1%
const PRE = STOCKS ? '_stock' : '';
const TAG = PRE + (N !== 20 ? '_x' + N : '');

const PP = x => (x == null || !isFinite(x)) ? '—' : (x > 0 ? '+' : '−') + (100 * Math.abs(x)).toFixed(2) + 'pp';
const PCT = x => (x == null || !isFinite(x)) ? '—' : (100 * x).toFixed(1) + '%';
const F2 = x => (x == null || !isFinite(x)) ? '—' : x.toFixed(2);
const tS = a => a.length < 3 ? null : (sd(a) ? mean(a) / (sd(a) / Math.sqrt(a.length)) : null);
const tPair = a => tS(a);   // 配对差同样用单样本 t

/* ---------------- 载入信号 + 行情 ---------------- */
const srcF = path.join(__dirname, 'out', 'bt_b23' + TAG + '.json');
const J = JSON.parse(fs.readFileSync(srcF, 'utf8'));
const sigs = J.rows.filter(z => z.lv === 3 && z.gap > 0 && z.gap != null);
const codeSet = [...new Set(sigs.map(z => z.code))];
const P = new Map();
for (const c of codeSet) {
  const ks = loadDaily(c, STOCKS ? DIR_S : DIR_D).filter(k => !k.bad);
  P.set(c, {
    ks,
    o: ks.map(k => k.o), h: ks.map(k => k.h), l: ks.map(k => k.l),
    c: ks.map(k => k.c), d: ks.map(k => k.date),
    idx: new Map(ks.map((k, i) => [k.date, i]))
  });
}

/* ---------------- 通用逐日模拟 ----------------
 * spec: { tp:[{at, frac}], stop, trail, trailAfter, holdOnly, weekly }
 * 返回 { ret, bars, deals, exit }
 */
function run(p, e, spec) {
  const ks = p.ks;
  const o0 = p.o[e];
  const last = Math.min(e + N, ks.length - 1);
  let pos = 1, realized = 0, deals = 0, peak = o0, trailOn = false, brokeAt = null;
  const tps = (spec.tp || []).map(t => ({ ...t, done: false }));
  let lastDeal = e;

  const sell = (px, frac, k) => {
    const f = Math.min(frac, pos);
    realized += f * (px / o0 - 1) - f * FEE;
    pos -= f;
    deals++;
    lastDeal = k;
  };

  for (let i = e; i <= last; i++) {
    /* 入场当天不动作（开盘刚买） */
    if (i === e) continue;
    const hi = p.h[i], lo = p.l[i], cl = p.c[i];

    /* 1) 止损（保守：同一天先判止损） */
    const stopAbs = spec.stopZg != null ? spec.stopZg : (spec.stop != null ? o0 * (1 - spec.stop) : null);
    if (stopAbs != null) {
      if (spec.grace) {
        /* 宽限版：跌破后给 grace 个交易日，收盘收回即视为噪音 */
        if (brokeAt == null && lo <= stopAbs) brokeAt = i;
        if (brokeAt != null) {
          if (cl > stopAbs) brokeAt = null;                       // 收回，重置
          else if (i - brokeAt >= spec.grace) {                   // 期限到仍未收回
            sell(cl, 1, i);
            return { ret: realized, bars: i - e, deals, exit: 'stop' };
          }
        }
      } else if (lo <= stopAbs) {
        const fill = Math.min(stopAbs, p.o[i]);   // 跳空按开盘
        sell(fill, 1, i);
        return { ret: realized, bars: i - e, deals, exit: 'stop' };
      }
    }

    /* 2) 移动止盈：先更新峰值再判回撤 */
    if (spec.trail != null) {
      if (spec.trailAfter != null) {
        if (hi >= o0 * (1 + spec.trailAfter)) trailOn = true;
      } else trailOn = true;
      if (hi > peak) peak = hi;
      if (trailOn) {
        const tp = peak * (1 - spec.trail);
        if (lo <= tp) {
          const fill = Math.min(tp, p.o[i]);
          sell(fill, 1, i);
          return { ret: realized, bars: i - e, deals, exit: 'trail' };
        }
      }
    }

    /* 3) 分批止盈（只在非周检日执行，或周检日补执行） */
    const isFri = spec.weekly ? (new Date(p.d[i]).getDay() === 5 || i === last) : true;
    if (isFri) {
      for (const t of tps) {
        if (t.done) continue;
        if (hi >= o0 * (1 + t.at)) {
          const fill = Math.max(o0 * (1 + t.at), p.o[i]);
          sell(fill, t.frac, i);
          t.done = true;
          if (pos <= 1e-9) return { ret: realized, bars: i - e, deals, exit: 'tp' };
        }
      }
    }
  }

  /* 到期按收盘 */
  if (pos > 1e-9) {
    sell(p.c[last], pos === 1 ? 1 : pos, last);
  }
  return { ret: realized, bars: last - e, deals, exit: 'time' };
}

/* ---------------- 规则表 ---------------- */
const RULES = {
  'A 死拿到期':            { tp: [], stop: null },
  'B1 +3% 全清':           { tp: [{ at: 0.03, frac: 1 }] },
  'B2 +5% 全清':           { tp: [{ at: 0.05, frac: 1 }] },
  'B3 +8% 全清':           { tp: [{ at: 0.08, frac: 1 }] },
  'B4 +10% 全清':          { tp: [{ at: 0.10, frac: 1 }] },
  'B5 +15% 全清':          { tp: [{ at: 0.15, frac: 1 }] },
  'B6 +20% 全清':          { tp: [{ at: 0.20, frac: 1 }] },
  'C1 +8% 卖一半':         { tp: [{ at: 0.08, frac: 0.5 }] },
  'C2 +5%减半 +10%清':     { tp: [{ at: 0.05, frac: 0.5 }, { at: 0.10, frac: 1 }] },
  'C3 +5%减半 +8%清':      { tp: [{ at: 0.05, frac: 0.5 }, { at: 0.08, frac: 1 }] },
  'C4 +3%减半 +8%清':      { tp: [{ at: 0.03, frac: 0.5 }, { at: 0.08, frac: 1 }] },
  'D1 峰值回撤3%':         { trail: 0.03 },
  'D2 涨5%后回撤3%':       { trail: 0.03, trailAfter: 0.05 },
  'D3 涨8%后回撤3%':       { trail: 0.03, trailAfter: 0.08 },
  'D4 涨8%后回撤5%':       { trail: 0.05, trailAfter: 0.08 },
  'E1 +8%全清 / -5%止损':  { tp: [{ at: 0.08, frac: 1 }], stop: 0.05 },
  'E2 +8%全清 / -8%止损':  { tp: [{ at: 0.08, frac: 1 }], stop: 0.08 },
  'E3 +8%全清 / -3%止损':  { tp: [{ at: 0.08, frac: 1 }], stop: 0.03 },
  'E4 +8%卖半 / -5%止损':  { tp: [{ at: 0.08, frac: 0.5 }], stop: 0.05 },
  'F1 周检 +8%全清':       { tp: [{ at: 0.08, frac: 1 }], weekly: true },
  'F2 周检 死拿':          { tp: [], weekly: true },
  /* 可执行版「不跌回就持有」：跌破 ZG 当天收盘走（对应报告第十三节的事后分组） */
  'G1 跌破ZG就走':          { tp: [], useZg: true },
  'G2 跌破ZG就走 / +8%清':  { tp: [{ at: 0.08, frac: 1 }], useZg: true },
  'G3 跌破ZG给5日收回':     { tp: [], useZg: true, grace: 5 },
};

/* ---------------- 路径统计：买了就涨 / 买了就跌 ---------------- */
const pathStat = { up3: 0, dn3: 0, flat3: 0, hit: {}, n: 0 };
const HITS = [0.03, 0.05, 0.08, 0.10, 0.15, 0.20];
const hitFinal = {};   // 达到过 X% 但最终（持有到期）为负的比例
for (const h of HITS) { pathStat.hit[h] = 0; hitFinal[h] = { reached: 0, endNeg: 0, endPos: 0 }; }

/* ---------------- 主循环 ---------------- */
const res = {};
for (const k of Object.keys(RULES)) res[k] = [];
let used = 0;
const firstDays = { tp8: [] };   // 首次触及 +8% 用了几天

for (const z of sigs) {
  const p = P.get(z.code);
  if (!p) continue;
  const e = p.idx.get(z.date);            // z.date 本身就是入场日（discT+1）
  if (e == null) continue;
  if (e + 3 >= p.ks.length) continue;
  used++;

  /* 路径：入场后前 3 个交易日方向 */
  const o0 = p.o[e];
  const c3 = p.c[Math.min(e + 3, p.ks.length - 1)];
  const r3 = c3 / o0 - 1;
  pathStat.n++;
  if (r3 > 0.01) pathStat.up3++; else if (r3 < -0.01) pathStat.dn3++; else pathStat.flat3++;

  const lastK = Math.min(e + N, p.ks.length - 1);
  for (const h of HITS) {
    let reached = false;
    for (let i = e + 1; i <= lastK; i++) if (p.h[i] >= o0 * (1 + h)) { reached = true; break; }
    if (reached) {
      pathStat.hit[h]++;
      hitFinal[h].reached++;
      const endR = p.c[lastK] / o0 - 1 - FEE;
      if (endR < 0) hitFinal[h].endNeg++; else hitFinal[h].endPos++;
    }
  }
  /* 首次触及 +8% 的天数 */
  for (let i = e + 1; i <= lastK; i++) if (p.h[i] >= o0 * 1.08) { firstDays.tp8.push(i - e); break; }

  let rDead = null;
  for (const k of Object.keys(RULES)) {
    let spec = RULES[k];
    /* 需要信号自身 ZG 的规则在运行时注入 */
    if (spec.useZg) spec = { ...spec, stopZg: z.zsZG };
    const r = run(p, e, spec);
    if (k === 'A 死拿到期') rDead = r.ret;
    res[k].push({ ret: r.ret, bars: r.bars, deals: r.deals, exit: r.exit, exS: z.exS, gap: z.gap, r3 });
  }
  /* 配对差 */
  const base = z.r - z.exS;               // 同季度基准（无条件均值）
  for (const k of Object.keys(RULES)) {
    const o = res[k][res[k].length - 1];
    o.dVsDead = o.ret - rDead;
    o.exNew = z.exS == null ? null : o.ret - base;
  }
}

/* ---------------- 输出 ---------------- */
const lines = [];
const say = s => { lines.push(s); console.log(s); };

say('=== ' + (STOCKS ? '个股' : 'ETF') + ' 三买 · 逐日可执行出场 · 最长持有 ' + N + ' 日 ===');
say('样本 ' + used + ' 笔（' + codeSet.length + ' 只标的）  入场=信号次根开盘，扣单边 0.1%');
say('基数：无条件 ' + N + ' 日基准 ' + PP(J.gMean) + '；三买同季超额见各规则末列');
say('');
say('规则'.padEnd(22) + '均值'.padStart(9) + '中位'.padStart(9) + '胜率'.padStart(7) +
  '盈亏比'.padStart(7) + '持有'.padStart(6) + '成交'.padStart(6) + '日均'.padStart(8) +
  '折算夏普'.padStart(8) + '超死拿(t)'.padStart(16) + '同季超额'.padStart(10));
say('');

const ranked = [];
for (const k of Object.keys(RULES)) {
  const a = res[k];
  if (a.length < 50) continue;
  const r = a.map(x => x.ret);
  const w = r.filter(v => v > 0), l = r.filter(v => v <= 0);
  const bars = mean(a.map(x => x.bars));
  const dv = a.map(x => x.dVsDead);
  const ex = a.map(x => x.exNew).filter(v => v != null);
  /* 折算夏普：把不同持有长度的单笔收益折算成同一时间轴（近似，未含再投资） */
  const perDay = mean(r) / bars;
  const dayVol = sd(r) / Math.sqrt(bars);
  const shp = dayVol ? perDay / dayVol * Math.sqrt(244) : null;
  const row = {
    k, m: mean(r), med: median(r), win: w.length / r.length,
    pl: (w.length && l.length) ? mean(w) / Math.abs(mean(l)) : null,
    bars, deals: mean(a.map(x => x.deals)),
    perDay, shp, dv: mean(dv), t: tPair(dv),
    ex: mean(ex), n: a.length
  };
  ranked.push(row);
  say(k.padEnd(22) + PP(row.m).padStart(9) + PP(row.med).padStart(9) + PCT(row.win).padStart(7) +
    F2(row.pl).padStart(7) + row.bars.toFixed(0).padStart(6) + row.deals.toFixed(2).padStart(6) +
    PP(row.perDay).padStart(8) + F2(row.shp).padStart(8) +
    (PP(row.dv) + '(' + F2(row.t) + ')').padStart(16) + PP(row.ex).padStart(10));
}

say('');
say('--- 出场原因分布（占比） ---');
for (const k of Object.keys(RULES)) {
  const a = res[k];
  if (a.length < 50) continue;
  const cnt = {};
  for (const x of a) cnt[x.exit] = (cnt[x.exit] || 0) + 1;
  say(k.padEnd(22) + Object.keys(cnt).map(e => e + ' ' + PCT(cnt[e] / a.length)).join('  '));
}

/* 路径 */
say('');
say('--- 入场后的真实路径（' + N + ' 日内） ---');
say('前 3 日：涨 ' + PCT(pathStat.up3 / pathStat.n) + ' / 平 ' + PCT(pathStat.flat3 / pathStat.n) +
  ' / 跌 ' + PCT(pathStat.dn3 / pathStat.n) + '   （n=' + pathStat.n + '）');
say('');
say('触及档位   达到比例   其中「到过但到期仍亏」   到过但到期为正');
for (const h of HITS) {
  const hf = hitFinal[h];
  if (!hf.reached) continue;
  say(('+' + (100 * h) + '%').padEnd(11) + PCT(hf.reached / pathStat.n).padStart(8) +
    PCT(hf.endNeg / hf.reached).padStart(22) + PCT(hf.endPos / hf.reached).padStart(16));
}
if (firstDays.tp8.length > 20) {
  firstDays.tp8.sort((a, b) => a - b);
  const q = p => firstDays.tp8[Math.floor((firstDays.tp8.length - 1) * p)];
  say('');
  say('首次触及 +8% 的天数（n=' + firstDays.tp8.length + '）：中位 ' + q(0.5) +
    ' 日，25 分位 ' + q(0.25) + '，75 分位 ' + q(0.75));
}

/* 按「买了就涨/就跌」分组 */
say('');
say('--- 按入场后前 3 日方向分组 ---');
const subset = lab => res['C1 +8% 卖一半'].map((x, i) => ({ x, dir: x.r3 })).filter(({ dir }) => {
  return lab === 'up' ? dir > 0.01 : lab === 'dn' ? dir < -0.01 : Math.abs(dir) <= 0.01;
}).map(o => o.x);
for (const [lab, nm] of [['up', '买了就涨'], ['dn', '买了就跌'], ['flat', '横盘']]) {
  const s = subset(lab);
  if (s.length < 40) continue;
  const idx = res['C1 +8% 卖一半'].map(x => x).indexOf(null);
  say('');
  say('【' + nm + '】n=' + s.length);
  say('规则'.padEnd(22) + '均值'.padStart(9) + '中位'.padStart(9) + '胜率'.padStart(7) + '持有'.padStart(6));
  for (const k of ['A 死拿到期', 'B2 +5% 全清', 'B3 +8% 全清', 'C1 +8% 卖一半', 'D2 涨5%后回撤3%', 'E1 +8%全清 / -5%止损']) {
    const a = res[k].filter(x => lab === 'up' ? x.r3 > 0.01 : lab === 'dn' ? x.r3 < -0.01 : Math.abs(x.r3) <= 0.01);
    if (a.length < 40) continue;
    const r = a.map(x => x.ret);
    const w = r.filter(v => v > 0);
    say(k.padEnd(22) + PP(mean(r)).padStart(9) + PP(median(r)).padStart(9) +
      PCT(w.length / r.length).padStart(7) + mean(a.map(x => x.bars)).toFixed(0).padStart(6));
  }
}

/* ---------------- 决策树：用前 3 日方向选规则（可执行，非事后） ---------------- */
say('');
say('--- 决策树：第 3 日收盘看方向，再选规则（无前视） ---');
const TREES = {
  'T1 涨→+8%卖半，跌→死拿': z => (z.r3 > 0.01 ? 'C1 +8% 卖一半' : 'A 死拿到期'),
  'T2 涨→+8%卖半，跌→+8%清': z => (z.r3 > 0.01 ? 'C1 +8% 卖一半' : 'B3 +8% 全清'),
  'T3 涨→死拿，跌→+5%清': z => (z.r3 > 0.01 ? 'A 死拿到期' : 'B2 +5% 全清'),
  'T4 涨→+8%卖半，平→死拿，跌→+5%清': z =>
    (z.r3 > 0.01 ? 'C1 +8% 卖一半' : z.r3 < -0.01 ? 'B2 +5% 全清' : 'A 死拿到期'),
};
say('策略'.padEnd(38) + 'n'.padStart(6) + '均值'.padStart(9) + '中位'.padStart(9) +
  '胜率'.padStart(7) + '折算夏普'.padStart(9) + '同季超额'.padStart(10));
{
  const baseArr = res['A 死拿到期'];
  for (const [lab, pick] of Object.entries(TREES)) {
    const rs = [], exs = [], bs = [];
    for (let i = 0; i < baseArr.length; i++) {
      const z = baseArr[i];
      const k = pick(z);
      const o = res[k][i];
      rs.push(o.ret); bs.push(o.bars);
      if (o.exNew != null) exs.push(o.exNew);
    }
    const bars = mean(bs), perDay = mean(rs) / bars, dayVol = sd(rs) / Math.sqrt(bars);
    say(lab.padEnd(38) + String(rs.length).padStart(6) + PP(mean(rs)).padStart(9) +
      PP(median(rs)).padStart(9) + PCT(rs.filter(v => v > 0).length / rs.length).padStart(7) +
      F2(dayVol ? perDay / dayVol * Math.sqrt(244) : null).padStart(9) + PP(mean(exs)).padStart(10));
  }
  /* 对照：纯死拿 */
  const rs = baseArr.map(x => x.ret), bs = baseArr.map(x => x.bars);
  const bars = mean(bs), perDay = mean(rs) / bars, dayVol = sd(rs) / Math.sqrt(bars);
  say('（对照）纯死拿到期'.padEnd(38) + String(rs.length).padStart(6) + PP(mean(rs)).padStart(9) +
    PP(median(rs)).padStart(9) + PCT(rs.filter(v => v > 0).length / rs.length).padStart(7) +
    F2(dayVol ? perDay / dayVol * Math.sqrt(244) : null).padStart(9) +
    PP(mean(baseArr.map(x => x.exNew).filter(v => v != null))).padStart(10));
}

const outDir = path.join(__dirname, 'out');
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'daily_exec' + TAG + '.txt'), lines.join('\n'), 'utf8');
fs.writeFileSync(path.join(outDir, 'daily_exec' + TAG + '.json'),
  JSON.stringify({ pool: STOCKS ? 'stock' : 'etf', N, n: used, pathStat, hitFinal, firstDays: firstDays.tp8, ranked }), 'utf8');
