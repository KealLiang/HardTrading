/* ==========================================================================
 * analyze_b23.js —— bt_b23.js 产物的分档统计与显著性检验
 * 用法：STOCKS=1 node analyze_b23.js    （读 out/bt_b23_stock.json）
 *       node analyze_b23.js             （读 out/bt_b23.json）
 * ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.js');

const STOCKS = process.env.STOCKS === '1';
const SUF = (STOCKS ? '_stock' : '') + (process.env.SUF || '');
const J = JSON.parse(fs.readFileSync(path.join(__dirname, 'out', 'bt_b23' + SUF + '.json'), 'utf8'));
const rows = J.rows;

const mean = L.mean, sd = L.sd, welchT = L.welchT;
const tStat = a => (a.length < 3 ? null : (sd(a) ? mean(a) / (sd(a) / Math.sqrt(a.length)) : null));
const PP = x => (x == null || !isFinite(x) ? '—' : (x > 0 ? '+' : '\u2212') + (100 * Math.abs(x)).toFixed(2) + 'pp');
const PCTS = x => (x == null || !isFinite(x) ? '—' : (100 * x).toFixed(1) + '%');
const F2 = x => (x == null || !isFinite(x) ? '—' : x.toFixed(2));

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

const rng = L.makeRng(20261213);
/* 置换检验：固定子集大小 k，只打乱「哪些样本属于子集」 */
function permP(all, pred, iters) {
  iters = iters || 2000;
  const ex = all.filter(z => z.ex4 != null);
  const vals = ex.map(z => z.ex4);
  const lab = ex.map(z => (pred(z) ? 1 : 0));
  const k = lab.reduce((a, b) => a + b, 0);
  if (k < 5 || ex.length - k < 5) return null;
  const obs = mean(vals.filter((_, i) => lab[i])) - mean(vals.filter((_, i) => !lab[i]));
  const idx = vals.map((_, i) => i);
  let cnt = 0;
  for (let it = 0; it < iters; it++) {
    for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); const tmp = idx[i]; idx[i] = idx[j]; idx[j] = tmp; }
    let sa = 0, sb = 0;
    for (let i = 0; i < k; i++) sa += vals[idx[i]];
    for (let i = k; i < idx.length; i++) sb += vals[idx[i]];
    const d = sa / k - sb / (idx.length - k);
    if (Math.abs(d) >= Math.abs(obs)) cnt++;
  }
  return { obs, p: cnt / iters, k, N: ex.length };
}

/* 分位切档 */
function qcut(vals, n) {
  const v = vals.filter(x => x != null && isFinite(x)).slice().sort((a, b) => a - b);
  if (!v.length) return [];
  const e = [];
  for (let i = 1; i < n; i++) e.push(v[Math.floor((v.length - 1) * i / n)]);
  const lo = v[0], hi = v[v.length - 1];
  return { edges: e, lo, hi };
}

const out = [];
const say = m => { out.push(m); console.log(m); };

function head(title, unit) {
  say('');
  say('--- ' + title + ' ---');
  say('分组'.padEnd(22) + String('n').padStart(5) + String('留存').padStart(7) +
    String('单笔').padStart(10) + String('超额ex4').padStart(11) + String('t').padStart(7) +
    String('胜率').padStart(7) + String('盈亏比').padStart(7));
}
function line(lab, sub, base) {
  const s = stat(sub);
  say(String(lab).padEnd(21) + String(s.n).padStart(5) +
    (base ? PCTS(s.n / base).padStart(7) : ''.padStart(7)) +
    PP(s.r).padStart(10) + PP(s.ex4).padStart(11) + F2(s.t).padStart(7) +
    PCTS(s.wr).padStart(7) + F2(s.pl).padStart(7));
  return s;
}

const B2 = rows.filter(z => z.lv === 2);
const B3 = rows.filter(z => z.lv === 3);
const B2CUR = B2.filter(z => z.nth === 1 && z.gap > 0);
const B3CUR = B3.filter(z => z.gap > 0);

say('=== 二买 / 三买 判定条件检验（' + (STOCKS ? '个股日线' : 'ETF 日线') + '，持 ' + J.x + ' 日）===');
say('候选池：二买 ' + B2.length + ' 笔（放宽到破前低 ' + (100 * 0.06).toFixed(0) + '%）' +
  '，三买 ' + B3.length + ' 笔（放宽到跌破 ZG ' + (100 * 0.05).toFixed(0) + '%）');
say('现行口径：二买 ' + B2CUR.length + ' 笔，三买 ' + B3CUR.length + ' 笔');

/* ==================== 二买 ==================== */
head('表 1：二买的「不破前低」边界（gap = 回抽低点相对一买极值）', B2.length);
const b2gaps = [[-0.06, -0.02], [-0.02, 0], [0, 0.01], [0.01, 0.03], [0.03, 0.06], [0.06, 9]];
for (const [a, b] of b2gaps) {
  const sub = B2.filter(z => z.nth === 1 && z.gap >= a && z.gap < b);
  line('gap ' + (a >= 9 ? '≥' : '[' + (100 * a).toFixed(0) + ', ' + (100 * b).toFixed(0) + ')') + '%', sub, B2CUR.length);
}
line('★ 现行 gap>0', B2CUR, B2CUR.length);
say('');
say('  累积口径（从严格到宽松）：');
for (const th of [0.03, 0.02, 0.01, 0, -0.01, -0.02, -0.03, -0.06]) {
  const sub = B2.filter(z => z.nth === 1 && z.gap >= th);
  line('  gap ≥ ' + (100 * th).toFixed(0) + '%', sub, B2CUR.length);
}

head('表 2：二买看第几次回抽（现行只看第一次）', B2CUR.length);
for (const nt of [1, 2, 3]) {
  const sub = B2.filter(z => z.nth === nt && z.gap > 0);
  line('第 ' + nt + ' 次同向回抽', sub, B2CUR.length);
}
line('前三次都算', B2.filter(z => z.nth <= 3 && z.gap > 0), B2CUR.length);

head('表 3：二买的回抽深度 retrace=（反弹高点−低点）/（反弹高点−一买极值）', B2CUR.length);
{
  const q = qcut(B2CUR.map(z => z.retrace), 5);
  if (q.edges) {
    const ed = [q.lo - 1e-9].concat(q.edges, [q.hi + 1e-9]);
    for (let i = 0; i < 5; i++) {
      const sub = B2CUR.filter(z => z.retrace >= ed[i] && z.retrace < ed[i + 1]);
      line('retrace ' + PCTS(ed[i] < 0 ? 0 : ed[i]) + '~' + (i === 4 ? '∞' : PCTS(ed[i + 1])), sub, B2CUR.length);
    }
  }
}

head('表 4：二买的反弹幅度 bounce=（一买后反弹高点/一买极值−1）', B2CUR.length);
{
  const q = qcut(B2CUR.map(z => z.bounce), 5);
  if (q.edges) {
    const ed = [q.lo - 1e-9].concat(q.edges, [q.hi + 1e-9]);
    for (let i = 0; i < 5; i++) {
      const sub = B2CUR.filter(z => z.bounce >= ed[i] && z.bounce < ed[i + 1]);
      line('bounce ' + PCTS(Math.max(0, ed[i])) + '~' + (i === 4 ? '∞' : PCTS(ed[i + 1])), sub, B2CUR.length);
    }
  }
}

head('表 5：二买回抽笔长度 penBars / 距一买的间隔 gapBars', B2CUR.length);
{
  const pb = [0, 8, 15, 25, 40, 9999];
  for (let i = 0; i < 5; i++) {
    const sub = B2CUR.filter(z => z.penBars >= pb[i] && z.penBars < pb[i + 1]);
    line('回抽笔 ' + pb[i] + '~' + (i === 4 ? '∞' : pb[i + 1]) + ' 根', sub, B2CUR.length);
  }
  const gb = [0, 15, 30, 60, 120, 99999];
  for (let i = 0; i < 5; i++) {
    const sub = B2CUR.filter(z => z.gapBars >= gb[i] && z.gapBars < gb[i + 1]);
    line('距一买 ' + gb[i] + '~' + (i === 4 ? '∞' : gb[i + 1]) + ' 根', sub, B2CUR.length);
  }
}

head('表 6：二买的前提——一买背驰比 divRatio 分档', B2CUR.length);
{
  const th = [[0, 0.3], [0.3, 0.5], [0.5, 0.65], [0.65, 0.85], [0.85, 1.2]];
  for (const [a, b] of th) {
    const sub = B2CUR.filter(z => z.divBasis === 'macd' && z.divRatio >= a && z.divRatio < b);
    line('背驰比 [' + a + ', ' + b + ')', sub, B2CUR.length);
  }
}

/* ==================== 三买 ==================== */
head('表 7：三买的「不破中枢」边界（gap = 回抽低点相对中枢上沿 ZG）', B3.length);
const b3gaps = [[-0.05, -0.025], [-0.025, 0], [0, 0.01], [0.01, 0.025], [0.025, 0.05], [0.05, 9]];
for (const [a, b] of b3gaps) {
  const sub = B3.filter(z => z.gap >= a && z.gap < b);
  line('gap ' + (a >= 9 ? '≥' : '[' + (100 * a).toFixed(1) + ', ' + (100 * b).toFixed(1) + ')') + '%', sub, B3CUR.length);
}
line('★ 现行 gap>0', B3CUR, B3CUR.length);
say('');
say('  累积口径：');
for (const th of [0.05, 0.03, 0.02, 0.01, 0, -0.01, -0.02, -0.03, -0.05]) {
  const sub = B3.filter(z => z.gap >= th);
  line('  gap ≥ ' + (100 * th).toFixed(1) + '%', sub, B3CUR.length);
}

head('表 8：中枢形态对三买的影响', B3CUR.length);
for (const [a, b] of [[3, 4], [4, 5], [5, 8], [8, 9999]]) {
  const sub = B3CUR.filter(z => z.zsParts >= a && z.zsParts < b);
  line('中枢 ' + a + '~' + (b === 9999 ? '∞' : b - 1) + ' 笔', sub, B3CUR.length);
}
{
  const q = qcut(B3CUR.map(z => z.zsRange), 3);
  if (q.edges) {
    const ed = [q.lo - 1e-9].concat(q.edges, [q.hi + 1e-9]);
    for (let i = 0; i < 3; i++) {
      const sub = B3CUR.filter(z => z.zsRange >= ed[i] && z.zsRange < ed[i + 1]);
      line('中枢厚度 ' + PCTS(Math.max(0, ed[i])) + '~' + (i === 2 ? '∞' : PCTS(ed[i + 1])), sub, B3CUR.length);
    }
  }
}
{
  const q = qcut(B3CUR.map(z => z.zsDur), 3);
  if (q.edges) {
    const ed = [q.lo - 1e-9].concat(q.edges, [q.hi + 1e-9]);
    for (let i = 0; i < 3; i++) {
      const sub = B3CUR.filter(z => z.zsDur >= ed[i] && z.zsDur < ed[i + 1]);
      line('中枢时长 ' + Math.round(Math.max(0, ed[i])) + '~' + (i === 2 ? '∞' : Math.round(ed[i + 1])) + ' 根', sub, B3CUR.length);
    }
  }
}

head('表 9：三买的突破强度 brkAmp（离开中枢那笔的涨幅）与回抽笔长', B3CUR.length);
{
  const q = qcut(B3CUR.map(z => z.brkAmp), 4);
  if (q.edges) {
    const ed = [q.lo - 1e-9].concat(q.edges, [q.hi + 1e-9]);
    for (let i = 0; i < 4; i++) {
      const sub = B3CUR.filter(z => z.brkAmp >= ed[i] && z.brkAmp < ed[i + 1]);
      line('突破幅度 ' + PCTS(Math.max(0, ed[i])) + '~' + (i === 3 ? '∞' : PCTS(ed[i + 1])), sub, B3CUR.length);
    }
  }
  const pb = [[0, 6], [6, 12], [12, 20], [20, 35], [35, 9999]];
  for (const [a, b] of pb) {
    const sub = B3CUR.filter(z => z.penBars >= a && z.penBars < b);
    line('回抽笔 ' + a + '~' + (b === 9999 ? '∞' : b) + ' 根', sub, B3CUR.length);
  }
}

head('表 10：三买距中枢结束的间隔 gapBars / 价位分位', B3CUR.length);
{
  const gb = [[0, 10], [10, 25], [25, 50], [50, 100], [100, 99999]];
  for (const [a, b] of gb) {
    const sub = B3CUR.filter(z => z.gapBars >= a && z.gapBars < b);
    line('距中枢 ' + a + '~' + (b === 99999 ? '∞' : b) + ' 根', sub, B3CUR.length);
  }
  const pq = [[0, 0.2], [0.2, 0.4], [0.4, 0.6], [0.6, 0.8], [0.8, 1.01]];
  for (const [a, b] of pq) {
    const sub = B3CUR.filter(z => z.pct >= a && z.pct < b);
    line('价位分位 ' + PCTS(a) + '~' + PCTS(b), sub, B3CUR.length);
  }
}

/* ==================== 稳健性 + 显著性 ==================== */
say('');
say('--- 表 11：分段稳健性（<2016 vs ≥2016）---');
say('分组'.padEnd(22) + '前段n'.padStart(6) + '前段ex4'.padStart(10) + '后段n'.padStart(7) + '后段ex4'.padStart(10) + '   方向');
function seg(lab, sub) {
  const a = sub.filter(z => z.date < '2016-01-01'), b = sub.filter(z => z.date >= '2016-01-01');
  const sa = stat(a), sb = stat(b);
  say(String(lab).padEnd(21) + String(sa.n).padStart(6) + PP(sa.ex4).padStart(10) +
    String(sb.n).padStart(7) + PP(sb.ex4).padStart(10) + '   ' +
    (sa.ex4 != null && sb.ex4 != null ? (sa.ex4 > 0) === (sb.ex4 > 0) ? '同向' : '反向' : '—'));
}
seg('二买 现行', B2CUR);
seg('二买 gap≥1%', B2.filter(z => z.nth === 1 && z.gap >= 0.01));
seg('三买 现行', B3CUR);
seg('三买 gap≥1%', B3.filter(z => z.gap >= 0.01));

say('');
say('--- 表 12：置换检验（子集 vs 其余，2000 次）---');
function permLine(lab, all, pred) {
  const p = permP(all, pred);
  say(String(lab).padEnd(30) + (p ? ('k=' + p.k + '/' + p.N + '  差 ' + PP(p.obs) + '  p=' + p.p.toFixed(4)) : '样本不足'));
}
permLine('二买 gap≥0（现行）', B2.filter(z => z.nth === 1), z => z.gap >= 0);
permLine('二买 gap≥1%', B2.filter(z => z.nth === 1), z => z.gap >= 0.01);
permLine('二买 gap≥2%', B2.filter(z => z.nth === 1), z => z.gap >= 0.02);
permLine('三买 gap≥0（现行）', B3, z => z.gap >= 0);
permLine('三买 gap≥1%', B3, z => z.gap >= 0.01);
permLine('三买 中枢≤4笔', B3CUR, z => z.zsParts <= 4);

/* 逐票符号 */
say('');
say('--- 表 13：逐票符号（每只标的：该子集 ex4 均值 − 全池 ex4 均值）---');
const byCode = {};
for (const z of rows) if (z.ex4 != null) (byCode[z.code] = byCode[z.code] || []).push(z);
function signTest(lab, pred) {
  let pos = 0, neg = 0;
  const all = rows.filter(z => z.ex4 != null);
  const base = mean(all.map(z => z.ex4));
  for (const c of Object.keys(byCode)) {
    const sub = byCode[c].filter(pred).filter(z => z.ex4 != null);
    if (sub.length < 3) continue;
    if (mean(sub.map(z => z.ex4)) > base) pos++; else neg++;
  }
  say(String(lab).padEnd(30) + '正 ' + pos + ' / 负 ' + neg + '  占比 ' + PCTS(pos / (pos + neg || 1)));
}
signTest('二买 现行', z => z.lv === 2 && z.nth === 1 && z.gap > 0);
signTest('三买 现行', z => z.lv === 3 && z.gap > 0);
signTest('三买 gap≥1%', z => z.lv === 3 && z.gap >= 0.01);

fs.writeFileSync(path.join(__dirname, 'out', 'analyze_b23' + SUF + '.txt'), out.join('\n') + '\n', 'utf8');
console.log('\n产物：out/analyze_b23' + SUF + '.txt');
