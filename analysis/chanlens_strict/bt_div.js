/* ==========================================================================
 * bt_div.js —— 背驰（一买）判定的力度算法对照实验
 *
 * 目的：结构判定（三笔同向 + 有重叠 + 创极值）完全不动，只替换「力度怎么算」，
 *       看哪一种更能筛出有效的一买。再额外测「完全不要背驰条件」的对照组，
 *       回答更根本的问题：背驰这个条件本身是加分还是减分。
 *
 * 口径（与 bt_hold.js 完全一致）：
 *   逐 bar 切片 analyze（只用 [0..t]）→ 首次发现即 discT，只接受 lag=1
 *   入场 = discT+1 开盘，持有 X=20 日，扣双边费 0.1%
 *   超额 ex4 = 单笔 − 同标的/同季度/同价位分位±0.15 的可入场日均值（对照池 ≥8）
 *
 * 用法：
 *   STOCKS=1 node bt_div.js    个股（data/stocks，43 只，2005 起）
 *   node bt_div.js             ETF（data/etfs，43 只）
 *   LIMIT=3 ...                只跑前 3 只（验证用）
 *   ONLY=000002,600519 ...     指定标的
 * ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.js');
const Chan = require('D:/Trading/plugins/chanlens/core/chan.js');

const STOCKS = process.env.STOCKS === '1';
const SRC = STOCKS ? L.DIR_S : L.DIR_D;
const MIN_DATE = STOCKS ? '2005-01-01' : '0000-00-00';
const TAG = (STOCKS ? '_stock' : '') + (process.env.NOEXT === '1' ? '_noext' : '');
const WARMUP = 500, WU_FLOOR = 120, MIN_USABLE = 100;
const FEE = 0.001;                 // 双边合计
const X = 20;                      // 持有 20 个交易日
const PCT_WIN = 250;               // 价位分位窗口
const PCT_BAND4 = 0.15;            // B4 分位带宽
const B4_MIN = 8;                  // B4 最少对照样本
const LIMIT = +(process.env.LIMIT || 0);
const ONLY = (process.env.CODES || '').split(',').map(s => s.trim()).filter(Boolean);
/* NOEXT=1：不要求第 3 笔创出新极值（即纳入「盘整背驰」） */
const NOEXT = process.env.NOEXT === '1';

const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
function sd(a) {
  if (a.length < 2) return null;
  const m = mean(a);
  return Math.sqrt(a.reduce((s, x) => s + (x - m) * (x - m), 0) / (a.length - 1));
}
const tStat = a => (a.length < 3 ? null : (sd(a) ? mean(a) / (sd(a) / Math.sqrt(a.length)) : null));
const PP = x => (x == null ? '—' : (x > 0 ? '+' : '\u2212') + (100 * Math.abs(x)).toFixed(2) + 'pp');
const PCT = x => (x == null ? '—' : (100 * x).toFixed(1) + '%');
const F2 = x => (x == null ? '—' : x.toFixed(2));

/* ---------------------------------------------------------------- 力度定义 */
/* 每种定义返回「段力度」，背驰比 = C段 / A段，越小说明后段越弱 */
function segForce(H, DIF, p) {
  const a = Math.max(0, Math.min(p.startK, p.endK));
  const b = Math.min(H.length - 1, Math.max(p.startK, p.endK));
  const bars = Math.max(1, b - a + 1);
  const dir = p.dir;
  let same = 0, abs = 0, hPeak = 0, dPeak = 0, dSame = 0;
  for (let i = a; i <= b; i++) {
    const h = H[i] || 0, d = DIF[i] || 0;
    if (dir > 0 ? h > 0 : h < 0) same += Math.abs(h);
    abs += Math.abs(h);
    if (Math.abs(h) > hPeak) hPeak = Math.abs(h);
    if (Math.abs(d) > dPeak) dPeak = Math.abs(d);
    if (dir > 0 ? d > 0 : d < 0) dSame += Math.abs(d);
  }
  const amp = Math.abs(p.endPrice - p.startPrice);
  return {
    macdSame: same,                       // ① 同向柱面积（引擎默认 same）
    macdAbs: abs,                         // ② 全部柱绝对值
    macdPerBar: same / bars,              // ③ 面积 / 根数
    histPeak: hPeak,                      // ④ 单根柱峰值
    difPeak: dPeak,                       // ⑤ 黄白线（DIF）最大高度
    difSame: dSame,                       // ⑥ DIF 同向面积
    priceAmp: amp,                        // ⑦ 价格幅度
    priceSlope: amp / bars,               // ⑧ 价格斜率
    priceTime: amp * bars,                // ⑨ 价格幅度 × 时间（"功"）
    bars
  };
}

const KINDS = [
  { k: 'macdSame', lab: '① MACD同向柱面积（现行）' },
  { k: 'macdAbs', lab: '② MACD全部柱绝对值' },
  { k: 'macdPerBar', lab: '③ MACD面积/根数' },
  { k: 'histPeak', lab: '④ 单根柱峰值' },
  { k: 'difPeak', lab: '⑤ 黄白线DIF最大高度' },
  { k: 'difSame', lab: '⑥ DIF同向面积' },
  { k: 'priceAmp', lab: '⑦ 纯价格幅度' },
  { k: 'priceSlope', lab: '⑧ 价格斜率（幅度/根）' },
  { k: 'priceTime', lab: '⑨ 价格幅度×时间' }
];

/* ---------------------------------------------------------------- 结构候选 */
/* 复刻 chan.js detectDivergenceBySequence 的结构条件，力度另行计算。
 * 必须扫全部三笔窗口：笔重排会把新的三笔组合插到中间，只看末尾会漏。 */
function seqCands(parts, H, DIF) {
  const out = [];
  for (let i = 0; i + 2 < parts.length; i++) {
    const a = parts[i], mid = parts[i + 1], c = parts[i + 2];
    if (a.dir !== c.dir) continue;
    const ZD = Math.max(a.low, mid.low, c.low);
    const ZG = Math.min(a.high, mid.high, c.high);
    if (ZD >= ZG) continue;                                  // 中间必须有重叠区（笔级别中枢）
    const dir = a.dir;
    const newExt = dir > 0 ? (c.high > a.high) : (c.low < a.low);
    if (!newExt && !NOEXT) continue;                         // 默认必须创出超过前段的新极值
    out.push({
      dir, readyK: c.endK, cA: c.endK - c.startK, newExt,
      targetPrice: dir > 0 ? c.high : c.low,
      A: segForce(H, DIF, a), C: segForce(H, DIF, c)
    });
  }
  return out;
}

/* ---------------------------------------------------------------- 工具 */
function warmupFor(n, code) {
  if (n >= WARMUP + 200) return WARMUP;
  return Math.max(WU_FLOOR, Math.min(WARMUP, n - 200));
}
function pctSeries(c) {
  const n = c.length, out = new Array(n).fill(null);
  for (let i = PCT_WIN; i < n; i++) {
    let lo = Infinity, hi = -Infinity;
    for (let j = i - PCT_WIN + 1; j <= i; j++) { if (c[j] < lo) lo = c[j]; if (c[j] > hi) hi = c[j]; }
    out[i] = hi > lo ? (c[i] - lo) / (hi - lo) : null;
  }
  return out;
}
/* 个股可交易掩码：一字涨停（开=高=低且涨幅>4.5%）与停牌复牌（间隔>15日）剔除 */
function tradableMask(p) {
  const n = p.c.length, m = new Array(n).fill(true);
  for (let i = 1; i < n; i++) {
    const o = p.o[i], h = p.h[i], l = p.l[i], pc = p.c[i - 1];
    if (o === h && h === l && pc > 0 && o / pc - 1 > 0.045) m[i] = false;
    if (p.dates[i] && p.dates[i - 1]) {
      const gap = (new Date(p.dates[i]) - new Date(p.dates[i - 1])) / 86400000;
      if (gap > 15) m[i] = false;
    }
  }
  return m;
}

/* ---------------------------------------------------------------- 主循环 */
let codes = L.listCodes(SRC);
if (ONLY.length) codes = codes.filter(c => ONLY.some(o => String(c).includes(o)));
if (LIMIT) codes = codes.slice(0, LIMIT);

const rows = [];        // 每个结构候选一行
let lagDrop = 0, noRoom = 0, candTotal = 0;

for (const code of codes) {
  let ks;
  try { ks = L.loadDaily(code, SRC); } catch (e) { process.stderr.write('skip ' + code + ' ' + e.message + '\n'); continue; }
  if (MIN_DATE !== '0000-00-00') ks = ks.filter(k => k.date >= MIN_DATE);
  const n = ks.length;
  if (n < WU_FLOOR + MIN_USABLE) { process.stderr.write('skip ' + code + ' 太短 ' + n + '\n'); continue; }

  const WU = warmupFor(n, code);
  const p = {
    code, dates: ks.map(k => k.date), o: ks.map(k => k.o), c: ks.map(k => k.c),
    h: ks.map(k => k.h), l: ks.map(k => k.l)
  };
  const pq = pctSeries(p.c);
  const trad = tradableMask(p);
  const quarters = p.dates.map(d => d.slice(0, 4) + 'Q' + (Math.floor((+d.slice(5, 7) - 1) / 3) + 1));

  /* B4 对照池：同季度、同价位分位带宽内的全部「可入场日」收益 */
  const byQ = {};
  for (let t = WU; t + X <= n - 1; t++) {
    if (!trad[t] || pq[t] == null) continue;
    const r = p.o[t + X] / p.o[t] - 1 - FEE;
    (byQ[quarters[t]] = byQ[quarters[t]] || []).push({ t, r, pc: pq[t] });
  }

  const seen = new Set();
  for (let t = WU; t < n; t++) {
    const res = Chan.analyze(ks.slice(0, t + 1), {});
    const macd = res.macd;
    const cands = seqCands(res.parts, macd.hist, macd.dif);
    for (const cd of cands) {
      const key = cd.dir + ':' + cd.readyK;
      if (seen.has(key)) continue;
      seen.add(key);
      candTotal++;
      const lag = t - cd.readyK;
      if (lag !== 1) { lagDrop++; continue; }

      const e = t + 1;
      if (e + X > n - 1) { noRoom++; continue; }
      if (!trad[e]) continue;

      const r = p.o[e + X] / p.o[e] - 1 - FEE;
      const ps = pq[e];
      let B4 = null;
      if (ps != null) {
        const pool = (byQ[quarters[e]] || []).filter(z => Math.abs(z.pc - ps) <= PCT_BAND4);
        if (pool.length >= B4_MIN) B4 = mean(pool.map(z => z.r));
      }

      /* 各定义的背驰比 = C / A。macdSame 完全复刻引擎（含 divFallbackAmplitude 退化） */
      const ratio = {}, basis = {};
      for (const K of KINDS) {
        const A = cd.A[K.k], C = cd.C[K.k];
        if (A > 0 && C > 0) { ratio[K.k] = C / A; basis[K.k] = 'macd'; }
        else if (K.k === 'macdSame' && cd.A.priceAmp > 0) {
          ratio[K.k] = cd.C.priceAmp / cd.A.priceAmp; basis[K.k] = 'amp';
        } else ratio[K.k] = null;
      }
      rows.push({
        code, date: p.dates[e], dir: cd.dir, readyK: cd.readyK, discT: t,
        r, B4, ex4: B4 == null ? null : r - B4, pct: ps,
        readyToDisc: cd.cA, newExt: cd.newExt, ratio, basis
      });
    }
  }
  process.stderr.write(code + ' n=' + n + ' 候选累计 ' + rows.length + '\n');
}

/* ---------------------------------------------------------------- 统计 */
function stat(sub) {
  const ex = sub.filter(z => z.ex4 != null);
  const rr = sub.map(z => z.r);
  const wins = rr.filter(v => v > 0), loss = rr.filter(v => v <= 0);
  return {
    n: sub.length, n4: ex.length,
    r: mean(rr),
    ex4: mean(ex.map(z => z.ex4)),
    t: tStat(ex.map(z => z.ex4)),
    wr: rr.length ? wins.length / rr.length : null,
    pl: (wins.length && loss.length) ? mean(wins) / Math.abs(mean(loss)) : null
  };
}

const out = [];
const say = m => { out.push(m); console.log(m); };

say('=== 背驰力度算法对照（' + (STOCKS ? '个股日线' : 'ETF 日线') + '，持 ' + X + ' 日，扣双边 0.1%）===');
say('标的 ' + codes.length + ' 只；结构候选 ' + candTotal + ' 个（lag≠1 剔除 ' + lagDrop +
  '，剩余天数不足 ' + noRoom + '）→ 有效样本 ' + rows.length + ' 笔');

/* 一买（底背驰）为主；顶背驰单列 */
const BUY = rows.filter(z => z.dir < 0);       // dir<0 的段创出新低 → 一买
const SELL = rows.filter(z => z.dir > 0);

say('');
say('--- 表 1：同一结构下，9 种力度定义（阈值统一 0.85，即后段力度 < 前段 85%）---');
say('力度定义                              n    占比  单笔收益   超额ex4     t     胜率   盈亏比');
const TH0 = 0.85;
const T1 = [];
for (const K of KINDS) {
  const sub = BUY.filter(z => z.ratio[K.k] != null && z.ratio[K.k] < TH0);
  const s = stat(sub);
  T1.push({ K, s });
  say(K.lab.padEnd(34) + String(s.n).padStart(5) + PCT(s.n / BUY.length).padStart(7) +
    PP(s.r).padStart(10) + PP(s.ex4).padStart(10) + F2(s.t).padStart(7) +
    PCT(s.wr).padStart(7) + F2(s.pl).padStart(8));
}

say('');
say('--- 表 2：更根本的对照 —— 要不要背驰条件 ---');
const sAll = stat(BUY);
say('不要背驰（只要「三笔同向+重叠+创新极值」）' + String(sAll.n).padStart(6) + PCT(1).padStart(7) +
  PP(sAll.r).padStart(10) + PP(sAll.ex4).padStart(10) + F2(sAll.t).padStart(7) +
  PCT(sAll.wr).padStart(7) + F2(sAll.pl).padStart(8));
for (const { K, s } of T1) {
  if (K.k !== 'macdSame') continue;
  say('现行口径（① + 0.85）'.padEnd(33) + String(s.n).padStart(6) + PCT(s.n / BUY.length).padStart(7) +
    PP(s.r).padStart(10) + PP(s.ex4).padStart(10) + F2(s.t).padStart(7) +
    PCT(s.wr).padStart(7) + F2(s.pl).padStart(8));
}

say('');
say('--- 表 3：阈值扫描（仅列表 1 中 |t| 最高的三种定义）---');
const top = T1.slice().sort((x, y) => Math.abs(y.s.t || 0) - Math.abs(x.s.t || 0)).slice(0, 3);
const THS = [0.3, 0.5, 0.7, 0.85, 1.0, 1.2, 1.5, 1.8];
for (const { K } of top) {
  say('  ' + K.lab);
  say('    阈值      n     留存   单笔收益   超额ex4     t     胜率   盈亏比');
  for (const th of THS) {
    const sub = BUY.filter(z => z.ratio[K.k] != null && z.ratio[K.k] < th);
    const s = stat(sub);
    say('    <' + th.toFixed(2).padEnd(6) + String(s.n).padStart(5) + PCT(s.n / BUY.length).padStart(8) +
      PP(s.r).padStart(10) + PP(s.ex4).padStart(10) + F2(s.t).padStart(7) +
      PCT(s.wr).padStart(7) + F2(s.pl).padStart(8));
  }
}

/* 表 4：现行口径的背驰比连续分档（比二元判定信息量大） */
say('');
say('--- 表 4：现行口径的背驰比（① MACD面积比）五分位，看是否越背驰越好 ---');
const withR = BUY.filter(z => z.ratio.macdSame != null);
const vs = withR.map(z => z.ratio.macdSame).slice().sort((a, b) => a - b);
const qs = [0, .2, .4, .6, .8].map(x => vs[Math.floor((vs.length - 1) * x)]);
const edges = qs.concat([vs[vs.length - 1] + 1e-9]);
say('分位   背驰比区间            n    单笔收益   超额ex4     t     胜率   盈亏比');
for (let i = 0; i < 5; i++) {
  const sub = withR.filter(z => z.ratio.macdSame >= edges[i] && z.ratio.macdSame < edges[i + 1]);
  const s = stat(sub);
  say(('Q' + (i + 1)).padEnd(6) +
    ('[' + (i === 0 ? '0' : edges[i].toFixed(2)) + ', ' + (i === 4 ? '∞' : edges[i + 1].toFixed(2)) + ')').padEnd(21) +
    String(s.n).padStart(5) + PP(s.r).padStart(10) + PP(s.ex4).padStart(10) + F2(s.t).padStart(7) +
    PCT(s.wr).padStart(7) + F2(s.pl).padStart(8));
}

/* 表 5：分时段稳健性（前段 <2016 / 后段 >=2016） */
say('');
say('--- 表 5：分段稳健性（<2016 vs ≥2016）---');
say('力度定义                          前段n  前段ex4   后段n  后段ex4   两段同向');
for (const K of KINDS) {
  const a = BUY.filter(z => z.date < '2016-01-01' && z.ratio[K.k] != null && z.ratio[K.k] < TH0);
  const b = BUY.filter(z => z.date >= '2016-01-01' && z.ratio[K.k] != null && z.ratio[K.k] < TH0);
  const sa = stat(a), sb = stat(b);
  const same = (sa.ex4 != null && sb.ex4 != null) ? ((sa.ex4 > 0) === (sb.ex4 > 0) ? '同向' : '反向') : '—';
  say(K.lab.padEnd(33) + String(sa.n).padStart(5) + PP(sa.ex4).padStart(10) +
    String(sb.n).padStart(7) + PP(sb.ex4).padStart(10) + '   ' + same);
}

/* 表 6：顶背驰（卖点）同样对比，供参考 */
if (SELL.length >= 60) {
  say('');
  say('--- 表 6：顶背驰（卖点方向，负超额=卖出后继续跌，即信号有效）---');
  const sAllS = stat(SELL);
  say('不要背驰'.padEnd(34) + String(sAllS.n).padStart(5) + PP(sAllS.ex4).padStart(10));
  for (const K of KINDS) {
    const s = stat(SELL.filter(z => z.ratio[K.k] != null && z.ratio[K.k] < TH0));
    say(K.lab.padEnd(33) + String(s.n).padStart(5) + PP(s.ex4).padStart(10) + F2(s.t).padStart(7));
  }
}

/* 落盘 */
const outDir = path.join(__dirname, 'out');
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'bt_div' + TAG + '.txt'), out.join('\n') + '\n', 'utf8');
fs.writeFileSync(path.join(outDir, 'bt_div' + TAG + '.json'),
  JSON.stringify({ pool: STOCKS ? 'stock' : 'etf', x: X, n: rows.length, cand: candTotal, rows }), 'utf8');
console.log('\n产物：out/bt_div' + TAG + '.txt / .json');
