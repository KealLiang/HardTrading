/* zg_break.js —— 三买"跌回中枢"是否失效：把跌回当状态变量，不当止损线
 *
 * 与 exits.js 的区别：
 *   exits.js 问"止损设在哪"，这是执行层。
 *   本脚本问"跌回中枢这件事本身有没有信息量、跌多深才有"，这是结构层。
 *
 * 做法：
 *   入场后逐日找「首次收盘跌破 ZG」这一天，记为事件。
 *   深度 d = (ZG − 当时收盘) / (ZG − ZD)，按中枢高度归一化（中枢中位只有 5.6%，绝对值没意义）。
 *   然后看事件之后 5/10/20 日的走势，以及和「从未跌回」组的对比。
 *   事件日收盘才知道 → 次日开盘可交易，无前视。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.js');
const mean = L.mean, med = L.median, sd = L.sd;

const PP = x => x == null ? '—' : (x > 0 ? '+' : '−') + (100 * Math.abs(x)).toFixed(2) + 'pp';
const PCT = x => x == null ? '—' : (100 * x).toFixed(1) + '%';
const F2 = x => x == null ? '—' : x.toFixed(2);
const tS = a => a.length < 3 ? null : (sd(a) ? mean(a) / (sd(a) / Math.sqrt(a.length)) : null);

const STOCKS = !!process.env.STOCKS;
const PRE = STOCKS ? '_stock' : '';
const SRC = STOCKS ? L.DIR_S : L.DIR_E;
const MAXB = +(process.env.MAXB || 60);
const FEE = 0.001;

const J = JSON.parse(fs.readFileSync(path.join(__dirname, 'out', 'bt_b23' + PRE + (MAXB !== 20 ? '_x' + MAXB : '') + '.json'), 'utf8'));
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

/* 对每笔找首次收盘跌破 ZG */
const ev = [];
for (const z of rows) {
  const p = px(z.code);
  const i0 = p.m.get(z.date);
  if (i0 == null) continue;
  const e = i0 + 1;
  if (e >= p.ks.length - 3) continue;
  const o0 = p.o[e];
  if (!(o0 > 0)) continue;
  const zg = z.zsZG, zd = z.zsZD, H = zg - zd;
  if (!(H > 0)) continue;

  let kb = -1;
  const last = Math.min(e + MAXB, p.ks.length - 1);
  for (let i = e + 1; i <= last; i++) {
    if (p.c[i] < zg) { kb = i; break; }
  }

  const rec = { code: z.code, date: z.date, e, o0, zg, zd, H, kb, exS: z.exS,
    depth: null, retAtBreak: null, fwd5: null, fwd10: null, fwd20: null,
    recover10: null, breakBars: null, hold60: null };

  /* 60 日死拿 */
  const x60 = Math.min(e + MAXB, p.ks.length - 1);
  rec.hold60 = p.o[x60] / o0 - 1 - FEE;

  if (kb > 0) {
    rec.depth = (zg - p.c[kb]) / H;
    rec.breakBars = kb - e;
    rec.retAtBreak = p.c[kb] / o0 - 1 - FEE;
    for (const [k, f] of [[5, 'fwd5'], [10, 'fwd10'], [20, 'fwd20']]) {
      const j = kb + k;
      if (j < p.ks.length) rec[f] = p.o[j] / p.o[kb + 1] - 1 - FEE;
    }
    /* 跌回后 10 日内是否收回 ZG 上方 */
    let back = false, kBack = -1;
    for (let i = kb + 1; i <= Math.min(kb + 10, p.ks.length - 1); i++) if (p.c[i] > zg) { back = true; kBack = i; break; }
    rec.recover10 = back;
    /* 收回后再买：从站上 ZG 的次日开盘持有 20 日 */
    if (kBack > 0 && kBack + 21 < p.ks.length) {
      rec.rebuy20 = p.o[kBack + 21] / p.o[kBack + 1] - 1 - FEE;
    }
  }
  ev.push(rec);
}

const lines = [];
const say = s => { lines.push(s); console.log(s); };

const broke = ev.filter(z => z.kb > 0);
const never = ev.filter(z => z.kb < 0);

say('三买「跌回中枢」结构检验 · ' + (STOCKS ? '个股' : 'ETF') + ' · n=' + ev.length + ' · 窗口 ' + MAXB + ' 日');
say('（跌回 = 入场后首次收盘 < ZG；深度按中枢高度 (ZG−ZD) 归一化）');
say('');
say('从未跌回 ZG：' + never.length + ' 笔（' + PCT(never.length / ev.length) + '）');
say('至少跌回一次：' + broke.length + ' 笔（' + PCT(broke.length / ev.length) + '），中位第 ' +
  med(broke.map(z => z.breakBars)).toFixed(0) + ' 日');
say('');
say('两组「60 日死拿」收益对比（这是关键：跌回到底有没有预示更差）');
say('  从未跌回：' + PP(mean(never.map(z => z.hold60))) + '  n=' + never.length + '  中位 ' + PP(med(never.map(z => z.hold60))));
say('  跌回过  ：' + PP(mean(broke.map(z => z.hold60))) + '  n=' + broke.length + '  中位 ' + PP(med(broke.map(z => z.hold60))));
const d0 = broke.map(z => z.hold60), d1 = never.map(z => z.hold60);
say('  差值（跌回 − 未跌回）：' + PP(mean(d0) - mean(d1)));
say('');
say('扣掉同季度基准后（exS，剔除"当时大盘在涨"）');
const e0 = never.map(z => z.exS).filter(v => v != null);
const e1 = broke.map(z => z.exS).filter(v => v != null);
say('  从未跌回：' + PP(mean(e0)) + '  n=' + e0.length + '  t=' + F2(tS(e0)));
say('  跌回过  ：' + PP(mean(e1)) + '  n=' + e1.length + '  t=' + F2(tS(e1)));
say('  差值：' + PP(mean(e0) - mean(e1)));
say('');

say('按「跌回深度」分档（d = 跌进中枢的比例，0=刚破 ZG，1=到 ZD）');
say('深度区间'.padEnd(18) + 'n'.padStart(6) + '占比'.padStart(8) + '60日死拿'.padStart(12) +
  '跌回后5日'.padStart(11) + '10日'.padStart(10) + '20日'.padStart(10) + '10日内收回ZG'.padStart(14));
const BANDS = [
  ['跌进 0~1/3', 0, 1 / 3],
  ['跌进 1/3~2/3', 1 / 3, 2 / 3],
  ['跌进 2/3~1', 2 / 3, 1],
  ['破 ZD（>1）', 1, 99],
];
for (const [lab, lo, hi] of BANDS) {
  const s = broke.filter(z => z.depth >= lo && z.depth < hi);
  if (s.length < 20) { say(lab.padEnd(18) + String(s.length).padStart(6) + '  （样本少）'); continue; }
  say(lab.padEnd(18) + String(s.length).padStart(6) + PCT(s.length / ev.length).padStart(8) +
    PP(mean(s.map(z => z.hold60))).padStart(12) +
    PP(mean(s.map(z => z.fwd5).filter(v => v != null))).padStart(11) +
    PP(mean(s.map(z => z.fwd10).filter(v => v != null))).padStart(10) +
    PP(mean(s.map(z => z.fwd20).filter(v => v != null))).padStart(10) +
    PCT(s.filter(z => z.recover10).length / s.length).padStart(14));
}
say('');

say('按「跌回速度」分档（入场到跌回几根）');
say('区间'.padEnd(18) + 'n'.padStart(6) + '60日死拿'.padStart(12) + '跌回后10日'.padStart(12) + '20日'.padStart(10));
for (const [lab, lo, hi] of [['1~3 根（立刻）', 0, 4], ['4~10 根', 4, 11], ['11~30 根', 11, 31], ['>30 根', 31, 999]]) {
  const s = broke.filter(z => z.breakBars >= lo && z.breakBars < hi);
  if (s.length < 20) continue;
  say(lab.padEnd(18) + String(s.length).padStart(6) + PP(mean(s.map(z => z.hold60))).padStart(12) +
    PP(mean(s.map(z => z.fwd10).filter(v => v != null))).padStart(12) +
    PP(mean(s.map(z => z.fwd20).filter(v => v != null))).padStart(10));
}
say('');

say('跌回后是否收回 ZG 上方（10 日内）');
say('状态'.padEnd(18) + 'n'.padStart(6) + '60日死拿'.padStart(12) + '跌回后10日'.padStart(12) + '20日'.padStart(10) + '收回后再买20日'.padStart(15));
for (const [lab, cond] of [['收回 ZG', z => z.recover10 === true], ['未收回', z => z.recover10 === false]]) {
  const s = broke.filter(cond);
  if (s.length < 20) continue;
  const rb = s.map(z => z.rebuy20).filter(v => v != null);
  say(lab.padEnd(18) + String(s.length).padStart(6) + PP(mean(s.map(z => z.hold60))).padStart(12) +
    PP(mean(s.map(z => z.fwd10).filter(v => v != null))).padStart(12) +
    PP(mean(s.map(z => z.fwd20).filter(v => v != null))).padStart(10) +
    (rb.length >= 20 ? PP(mean(rb)) + '(n' + rb.length + ')' : '—').padStart(15));
}
say('「收回后再买20日」= 跌回后首次收盘站上 ZG 的次日开盘入场、持有 20 日（这是跌回后的二次机会检验）');
say('');

/* 深度与后续收益的相关性（只在跌回组内） */
function corr(a, b) {
  const n = a.length, ma = mean(a), mb = mean(b);
  let s = 0, sa = 0, sb = 0;
  for (let i = 0; i < n; i++) { s += (a[i] - ma) * (b[i] - mb); sa += (a[i] - ma) ** 2; sb += (b[i] - mb) ** 2; }
  return sa && sb ? s / Math.sqrt(sa * sb) : null;
}
const ok20 = broke.filter(z => z.depth != null && z.fwd20 != null);
say('跌回深度 vs 后续收益的相关系数（n=' + ok20.length + '）');
say('  vs 跌回后 20 日收益：' + F2(corr(ok20.map(z => z.depth), ok20.map(z => z.fwd20))));
const okh = broke.filter(z => z.depth != null);
say('  vs 60 日死拿收益  ：' + F2(corr(okh.map(z => z.depth), okh.map(z => z.hold60))));

fs.writeFileSync(path.join(__dirname, 'out', 'zg_break' + PRE + (MAXB !== 60 ? '_x' + MAXB : '') + '.txt'), lines.join('\n'), 'utf8');
