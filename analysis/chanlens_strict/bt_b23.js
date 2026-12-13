/* ==========================================================================
 * bt_b23.js —— 二买 / 三买 判定条件的参数与阈值检验
 *
 * 与 bt_div.js 的区别：二买/三买不是"一个比值 < 阈值"那种单参数判定，
 * 而是带结构化边界的判定（二买=回抽不破前低，三买=回抽不破 ZG）。
 * 所以这里不去枚举参数值，而是**把判定边界放宽**，让候选连同"越界程度"
 * 一起进池，事后再按 gap 切任意阈值 —— 一次结构计算，等价于扫描全部阈值。
 *
 * 每笔候选记录：
 *   二买 gap     = cand.low / 一买极值 - 1      （>0 才是现行口径，<0 是擦边破）
 *   二买 retrace = (反弹高点 - 低点)/(反弹高点 - 一买极值)，回抽深度
 *   二买 nth     = 第几次同向回抽（1=现行只看的那次）
 *   三买 gap     = pp.low / 中枢ZG - 1
 *   三买 brkAmp  = 离开中枢那笔的涨幅（突破强度）
 *   三买 zsParts = 中枢由几笔构成
 *
 * 口径（与 bt_div.js 一致）：
 *   逐 bar 切片 analyze → 首次发现即 discT，只接受 lag=1
 *   入场 = discT+1 开盘，持有 X=20 日，扣双边费 0.1%
 *   超额 ex4 = 单笔 − 同标的/同季度/同价位分位±0.15 的可入场日均值（对照池 ≥8）
 *
 * 用法：
 *   STOCKS=1 node bt_b23.js      个股日线（data/stocks，43 只，2005 起）
 *   node bt_b23.js                ETF 日线
 *   CHECK=1 CODES=600036 node bt_b23.js   对账：复刻 vs 引擎 points 逐笔比对
 *   ZSMIN=4 / ZSSRC=seg / MINFX=3 / DIVR=0.7 / PONTS=1 ...   覆盖结构参数
 * ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.js');
const Chan = require('D:/Trading/plugins/chanlens/core/chan.js');

const STOCKS = process.env.STOCKS === '1';
const SRC = STOCKS ? L.DIR_S : L.DIR_D;
const MIN_DATE = STOCKS ? '2005-01-01' : '0000-00-00';
const WARMUP = 500, WU_FLOOR = 120, MIN_USABLE = 100;
const FEE = 0.001;
const X = +(process.env.X || 20);
const SUF = (STOCKS ? '_stock' : '') + (process.env.SUF || '') + (X !== 20 ? '_x' + X : '');
const PCT_WIN = 250, PCT_BAND4 = 0.15, B4_MIN = 8;
const LIMIT = +(process.env.LIMIT || 0);
const ONLY = (process.env.CODES || '').split(',').map(s => s.trim()).filter(Boolean);
const CHECK = process.env.CHECK === '1';

/* 候选池放宽幅度：为了能测"擦边"和"小破"，先收进来再离线切 */
const B2_SLACK = 0.06;
const B3_SLACK = 0.05;
const MAX_NTH = 3;          // 二买最多看前三次同向回抽

const OPTS = {};
if (process.env.ZSMIN) OPTS.zsMinParts = +process.env.ZSMIN;
if (process.env.ZSSRC) OPTS.zsSource = process.env.ZSSRC;
if (process.env.MINFX) OPTS.minFxGap = +process.env.MINFX;
if (process.env.DIVR) OPTS.divMinForceRatio = +process.env.DIVR;
if (process.env.PONTS) OPTS.pointsOnSegs = process.env.PONTS === '1';
if (process.env.ZSEXT) OPTS.zsExtendUpdate = process.env.ZSEXT === '1';
if (process.env.BIREQ) OPTS.biRequireBreak = process.env.BIREQ === '1';
if (process.env.NOMERGE) OPTS.merge = false;

const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);

/* ============================================================ 候选生成 */
function firstPartIdxAfter(parts, k) {
  for (let i = 0; i < parts.length; i++) if (parts[i].endK >= k) return i;
  return -1;
}

/**
 * 复刻 chan.js detectPoints 的二买/三买，但把"不破"的边界放宽成 slack，
 * 并把越界程度 gap 记录下来。现行口径 = 三买 gap>0；二买 nth===1 && gap>0。
 */
function cands23(res, parts) {
  const zss = res.zhongshus, divs = res.divergences;
  const out = [];

  /* —— 三买：中枢之后第一笔（dir<0）的低点 vs 中枢上沿 ZG —— */
  for (const zs of zss) {
    let pi = -1;
    for (let i = 0; i < parts.length; i++) {
      if (parts[i].startK != null && zs.endK != null && parts[i].startK >= zs.endK) { pi = i; break; }
    }
    if (pi < 0) continue;
    const pp = parts[pi];
    if (pp.dir >= 0) continue;                       // 只测买方向
    const gap = pp.low / zs.ZG - 1;
    if (gap < -B3_SLACK) continue;
    const brk = pi - 1 >= 0 ? parts[pi - 1] : null;   // 离开中枢的突破笔
    out.push({
      lv: 3, k: pp.endK, readyK: pp.endK, price: pp.low,
      gap, zsZG: zs.ZG, zsZD: zs.ZD,
      penBars: pp.endK - pp.startK,
      gapBars: pp.endK - zs.endK,
      zsParts: zs.partCount,
      zsDur: zs.endK - zs.startK,
      zsRange: zs.ZG / zs.ZD - 1,
      brkAmp: brk ? brk.endPrice / brk.startPrice - 1 : null,
      brkBars: brk ? brk.endK - brk.startK : null,
      brkDir: brk ? brk.dir : null
    });
  }

  /* —— 二买：一买之后跳过第一笔反弹，再看同向回抽的低点 vs 一买极值 —— */
  for (let qi = 0; qi < divs.length; qi++) {
    const d = divs[qi];
    if (d.type <= 0) continue;                        // 只测买方向（一买）
    const ri = firstPartIdxAfter(parts, d.targetK);
    if (ri < 0) continue;
    const refDir = parts[ri].dir;
    let nth = 0;
    let refHigh = -Infinity;                          // 反弹至今的最高点
    for (let t = ri; t < parts.length; t++) {
      if (parts[t].high > refHigh) refHigh = parts[t].high;
      if (parts[t].dir !== refDir) continue;
      if (t === ri) continue;                         // 起始那笔本身若有同向，跳过
      nth++;
      const cand = parts[t];
      const gap = cand.low / d.targetPrice - 1;
      if (gap >= -B2_SLACK) {
        out.push({
          lv: 2, k: cand.endK, readyK: cand.endK, price: cand.low,
          gap, nth,
          penBars: cand.endK - cand.startK,
          gapBars: cand.endK - d.targetK,
          retrace: refHigh > d.targetPrice ? (refHigh - cand.low) / (refHigh - d.targetPrice) : null,
          bounce: refHigh / d.targetPrice - 1,        // 一买后的反弹幅度
          divRatio: d.ratio, divBasis: d.basis,
          b1price: d.targetPrice
        });
      }
      if (nth >= MAX_NTH) break;
    }
  }
  return out;
}

/* ============================================================ 工具 */
function warmupFor(n) {
  if (n >= WARMUP + 200) return WARMUP;
  return Math.max(WU_FLOOR, Math.min(WARMUP, n - 200));
}
/* 止损口径：以 stop 为硬止损，先触则在触发根出场（跳空按开盘价），否则持有到期 */
function barrierRun(p, e, X, stop) {
  const o0 = p.o[e];
  if (!(o0 > 0)) return null;
  let mfe = 0, hitK = -1;
  for (let i = e; i <= e + X; i++) {
    if (p.h[i] / o0 - 1 > mfe) mfe = p.h[i] / o0 - 1;
    if (hitK < 0 && stop != null && p.l[i] <= stop) hitK = i;
  }
  const exitK = hitK >= 0 ? hitK : e + X;
  const exitPx = hitK >= 0 ? Math.min(stop, p.o[hitK]) : p.o[e + X];
  return { rStop: exitPx / o0 - 1 - FEE, hit: hitK >= 0, hitBars: hitK >= 0 ? hitK - e : null, mfe };
}
function pctSeries(c) {  const n = c.length, out = new Array(n).fill(null);
  for (let i = PCT_WIN; i < n; i++) {
    let lo = Infinity, hi = -Infinity;
    for (let j = i - PCT_WIN + 1; j <= i; j++) { if (c[j] < lo) lo = c[j]; if (c[j] > hi) hi = c[j]; }
    out[i] = hi > lo ? (c[i] - lo) / (hi - lo) : null;
  }
  return out;
}
/* 自适应标尺：ATR20/close（百分比化的日均真实波幅） */
function atrPctSeries(p) {
  const n = p.c.length, out = new Array(n).fill(null);
  const W = 20;
  let sum = 0;
  for (let i = 1; i < n; i++) {
    const tr = Math.max(p.h[i] - p.l[i], Math.abs(p.h[i] - p.c[i - 1]), Math.abs(p.l[i] - p.c[i - 1]));
    if (i <= W) {
      sum += tr;
      if (i === W && p.c[i] > 0) out[i] = (sum / W) / p.c[i];
    } else {
      sum += tr - Math.max(p.h[i - W] - p.l[i - W], Math.abs(p.h[i - W] - p.c[i - W - 1]), Math.abs(p.l[i - W] - p.c[i - W - 1]));
      if (p.c[i] > 0) out[i] = (sum / W) / p.c[i];
    }
  }
  return out;
}
/* 自适应标尺：20 日对数收益标准差（波动率） */
function sigmaSeries(c, W) {
  const n = c.length, out = new Array(n).fill(null);
  for (let i = W; i < n; i++) {
    let s = 0, s2 = 0;
    for (let j = i - W + 1; j <= i; j++) {
      const r = Math.log(c[j] / c[j - 1]);
      s += r; s2 += r * r;
    }
    const m = s / W;
    out[i] = Math.sqrt(Math.max(0, s2 / W - m * m));
  }
  return out;
}
function tradableMask(p) {  const n = p.c.length, m = new Array(n).fill(true);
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

/* ============================================================ 主循环 */
let codes = L.listCodes(SRC);
if (ONLY.length) codes = codes.filter(c => ONLY.some(o => String(c).includes(o)));
if (LIMIT) codes = codes.slice(0, LIMIT);

const rows = [];
let lagDrop = 0, noRoom = 0, candTotal = 0, lagHist = {}, lagSlow = 0, warmLag = 0;
let gSum = 0, gN = 0;          // 全样本无条件基准（跨标的合并，与 etf_daily_study 口径一致）
let checkMismatch = 0, checkBoth = 0;

for (const code of codes) {
  let ks;
  try { ks = L.loadDaily(code, SRC); } catch (e) { process.stderr.write('skip ' + code + ' ' + e.message + '\n'); continue; }
  if (MIN_DATE !== '0000-00-00') ks = ks.filter(k => k.date >= MIN_DATE);
  const n = ks.length;
  if (n < WU_FLOOR + MIN_USABLE) { process.stderr.write('skip ' + code + ' 太短 ' + n + '\n'); continue; }

  const WU = warmupFor(n);
  const p = {
    code, dates: ks.map(k => k.date), o: ks.map(k => k.o), c: ks.map(k => k.c),
    h: ks.map(k => k.h), l: ks.map(k => k.l)
  };
  const pq = pctSeries(p.c);
  const atrS = atrPctSeries(p);
  const sigS = sigmaSeries(p.c, 20);
  const trad = tradableMask(p);
  const quarters = p.dates.map(d => d.slice(0, 4) + 'Q' + (Math.floor((+d.slice(5, 7) - 1) / 3) + 1));

  const byQ = {}, qAll = {};
  for (let t = WU; t + X <= n - 1; t++) {
    if (!trad[t] || pq[t] == null) continue;
    const r = p.o[t + X] / p.o[t] - 1 - FEE;
    (byQ[quarters[t]] = byQ[quarters[t]] || []).push({ t, r, pc: pq[t] });
    (qAll[quarters[t]] = qAll[quarters[t]] || []).push(r);
    gSum += r; gN++;
  }

  const seen = new Set();
  for (let t = WU; t < n; t++) {
    const res = Chan.analyze(ks.slice(0, t + 1), OPTS);
    /* 买卖点的 parts 口径由 pointsOnSegs 决定，与 zsSource 无关（引擎同此口径） */
    const pointParts = OPTS.pointsOnSegs ? res.segs : res.bis;
    const cands = cands23(res, pointParts);

    /* 对账：现行子集必须与引擎 points(level 2/3, 买方向) 的集合完全相等 */
    if (CHECK) {
      const engSet = new Set(res.points.filter(z => (z.level === 2 || z.level === 3) && z.type > 0)
        .map(z => z.level + ':' + z._k));
      const mineSet = new Set(cands.filter(cd => cd.lv === 3 ? cd.gap > 0 : (cd.nth === 1 && cd.gap > 0))
        .map(cd => cd.lv + ':' + cd.k));
      for (const k of engSet) {
        checkBoth++;
        if (!mineSet.has(k)) { checkMismatch++; process.stderr.write('MISS t=' + t + ' ' + code + ' ' + k + '\n'); }
      }
      for (const k of mineSet) {
        if (!engSet.has(k)) { checkMismatch++; process.stderr.write('EXTRA t=' + t + ' ' + code + ' ' + k + '\n'); }
      }
    }

    for (const cd of cands) {
      const key = cd.lv + ':' + cd.k;
      if (seen.has(key)) continue;
      seen.add(key);
      candTotal++;

      const lag = t - cd.readyK;
      /* lag 审计只统计预热期之后的结构：readyK < WU 的"大 lag"是切片起点造成的假象 */
      if (cd.readyK >= WU) {
        lagHist[lag] = (lagHist[lag] || 0) + 1;
        if (lag > 1) lagSlow++;
      } else warmLag++;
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

      const o = Object.assign({}, cd, {
        code, date: p.dates[e], discT: t, r, B4, ex4: B4 == null ? null : r - B4, pct: ps,
        atrPct: atrS[t], sig20: sigS[t],
        exS: qAll[quarters[e]] ? r - mean(qAll[quarters[e]]) : null
      });
      /* 止损口径：三买止损=中枢上沿 ZG，二买止损=一买极值 */
      const stopPx = cd.lv === 3 ? cd.zsZG : cd.b1price;
      const bar = (stopPx != null && stopPx < p.o[e]) ? barrierRun(p, e, X, stopPx) : null;
      if (bar) { o.rStop = bar.rStop; o.hit = bar.hit; o.hitBars = bar.hitBars; o.mfe = bar.mfe; o.stopDist = stopPx / p.o[e] - 1; }
      delete o.k;
      rows.push(o);
    }
  }
  process.stderr.write(code + ' n=' + n + ' 候选累计 ' + rows.length + '\n');
}

if (CHECK) {
  console.log('=== 对账 ===');
  console.log('比对候选 ' + checkBoth + ' 个，不一致 ' + checkMismatch + ' 个');
  console.log('lag 分布：' + JSON.stringify(lagHist));
  process.exit(0);
}

const outDir = path.join(__dirname, 'out');
if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true });
const gMean = gN ? gSum / gN : null;
for (const z of rows) z.exU = gMean == null ? null : z.r - gMean;
fs.writeFileSync(path.join(outDir, 'bt_b23' + SUF + '.json'),
  JSON.stringify({ pool: STOCKS ? 'stock' : 'etf', x: X, opts: OPTS, n: rows.length, cand: candTotal, lagHist, lagSlow, warmLag, gMean, rows }), 'utf8');
console.log('标的 ' + codes.length + ' 只；候选 ' + candTotal + ' 个（lag≠1 剔除 ' + lagDrop + '，天数不足 ' + noRoom + '）→ 入池 ' + rows.length);
console.log('lag 分布（仅预热期后，readyK≥WU）：' + JSON.stringify(lagHist) + '  lag>1 共 ' + lagSlow + '；预热期遗留 ' + warmLag);
console.log('产物：out/bt_b23' + SUF + '.json');
