/* ==========================================================================
 * xcheck_b23.js —— 交叉验证：换持有期、换基准、控制价位分位
 * ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.js');
const mean = L.mean, sd = L.sd;
const tStat = a => (a.length < 3 ? null : (sd(a) ? mean(a) / (sd(a) / Math.sqrt(a.length)) : null));
const PP = x => (x == null || !isFinite(x) ? '—' : (x > 0 ? '+' : '\u2212') + (100 * Math.abs(x)).toFixed(2) + 'pp');
const F2 = x => (x == null || !isFinite(x) ? '—' : x.toFixed(2));
const PCTS = x => (x == null || !isFinite(x) ? '—' : (100 * x).toFixed(1) + '%');

function st(sub, key) {
  const a = sub.map(z => z[key]).filter(v => v != null && isFinite(v));
  return { n: a.length, m: mean(a), t: tStat(a) };
}
function load(f) {
  try { return JSON.parse(fs.readFileSync(path.join(__dirname, 'out', f), 'utf8')); } catch (e) { return null; }
}

const out = [];
const say = m => { out.push(m); console.log(m); };

say('=== 交叉验证：持有期 × 基准（ex4=同价位分位，exS=同季度，exU=全样本无条件）===');
say('池/期           信号    n    单笔r      ex4(同价位)      exS(同季度)     exU(无条件)   ex4.t  exS.t  exU.t');
const sets = [
  ['个股', 'bt_b23_stock.json'], ['个股', 'bt_b23_stock_x10.json'], ['个股', 'bt_b23_stock_x60.json'],
  ['ETF ', 'bt_b23.json'], ['ETF ', 'bt_b23_x10.json'], ['ETF ', 'bt_b23_x60.json']
];
for (const [pool, f] of sets) {
  const J = load(f);
  if (!J) continue;
  const rows = J.rows;
  const b2 = rows.filter(z => z.lv === 2 && z.nth === 1 && z.gap > 0);
  const b3 = rows.filter(z => z.lv === 3 && z.gap > 0);
  for (const [lab, sub] of [['二买', b2], ['三买', b3]]) {
    const r = st(sub, 'r'), e4 = st(sub, 'ex4'), es = st(sub, 'exS'), eu = st(sub, 'exU');
    say((pool + ' X=' + J.x).padEnd(15) + lab.padEnd(5) + String(r.n).padStart(6) +
      PP(r.m).padStart(9) + PP(e4.m).padStart(13) + PP(es.m).padStart(15) +
      PP(eu.m).padStart(14) + F2(e4.t).padStart(7) + F2(es.t).padStart(7) + F2(eu.t).padStart(7));
  }
}

say('');
say('=== 二买：控制价位分位后，gap 效应是否仍在（每格：n / ex4）===');
{
  const J = load('bt_b23_stock.json');
  const B2 = J.rows.filter(z => z.lv === 2 && z.nth === 1);
  const pctB = [[0, 0.3], [0.3, 0.6], [0.6, 0.8], [0.8, 1.01]];
  const gapB = [[-0.06, 0], [0, 0.01], [0.01, 0.03], [0.03, 9]];
  let hdr = 'gap\\分位'.padEnd(14);
  for (const [a, b] of pctB) hdr += (PCTS(a) + '~' + PCTS(b)).padStart(15);
  say(hdr);
  for (const [ga, gb] of gapB) {
    let sLine = ((ga >= 9 ? '≥' : (100 * ga).toFixed(0) + '~' + (100 * gb).toFixed(0)) + '%').padEnd(14);
    for (const [pa, pb] of pctB) {
      const sub = B2.filter(z => z.gap >= ga && z.gap < gb && z.pct >= pa && z.pct < pb);
      const e = st(sub, 'ex4');
      sLine += ((e.n < 5 ? '—' : e.n + '/' + PP(e.m))).padStart(15);
    }
    say(sLine);
  }
}

say('');
say('=== 三买：控制价位分位后（个股 X=20，每格 n / ex4）===');
{
  const J = load('bt_b23_stock.json');
  const B3 = J.rows.filter(z => z.lv === 3);
  const pctB = [[0, 0.6], [0.6, 0.8], [0.8, 1.01]];
  const gB = [[0, 0.01], [0.01, 0.025], [0.025, 0.05], [0.05, 9]];
  let hdr = 'gap\\分位'.padEnd(14);
  for (const [a, b] of pctB) hdr += (PCTS(a) + '~' + PCTS(b)).padStart(16);
  say(hdr);
  for (const [ga, gb] of gB) {
    let sLine = ((100 * ga).toFixed(1) + '~' + (gb >= 9 ? '∞' : (100 * gb).toFixed(1)) + '%').padEnd(14);
    for (const [pa, pb] of pctB) {
      const sub = B3.filter(z => z.gap >= ga && z.gap < gb && z.pct >= pa && z.pct < pb);
      const e = st(sub, 'ex4');
      sLine += ((e.n < 5 ? '—' : e.n + '/' + PP(e.m))).padStart(16);
    }
    say(sLine);
  }
}

say('');
say('=== 三买：信号密度检查（同一标的相邻信号的间隔，日）===');
for (const [pool, f] of [['个股', 'bt_b23_stock.json'], ['ETF ', 'bt_b23.json']]) {
  const J = load(f);
  const B3 = J.rows.filter(z => z.lv === 3 && z.gap > 0).sort((a, b) => a.code < b.code ? -1 : a.code > b.code ? 1 : a.discT - b.discT);
  const gaps = [];
  for (let i = 1; i < B3.length; i++) if (B3[i].code === B3[i - 1].code) gaps.push(B3[i].discT - B3[i - 1].discT);
  gaps.sort((a, b) => a - b);
  const q = L.quantile;
  say(pool + ' 相邻信号间隔：中位 ' + q(gaps, 0.5) + ' 日，25% ' + q(gaps, 0.25) + ' 日，75% ' + q(gaps, 0.75) +
    ' 日；间隔≤20日（持仓重叠）占 ' + PCTS(gaps.filter(g => g <= J.x).length / gaps.length));
}

fs.writeFileSync(path.join(__dirname, 'out', 'xcheck_b23.txt'), out.join('\n') + '\n', 'utf8');
console.log('\n产物：out/xcheck_b23.txt');
