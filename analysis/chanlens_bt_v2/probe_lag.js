/* ==========================================================================
 * probe_lag.js —— 统计 sim_annual 实际信号候选的「发现滞后」分布
 *
 * lag = 首次发现日 t − readyK。
 *   lag=0 ：readyK 当根确认 → readyK+1 开盘入场，完全可执行（干净）
 *   lag=1 ：入场 bar = 发现 bar 当根开盘 → 盘中不可执行（严格说也是前视）
 *   lag>=2：入场价在发现之前 → 明确前视偏差
 * ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.js');
const Chan = require('D:/Trading/plugins/chanlens/core/chan.js');

const TF = process.env.TF || 'daily';
const WARMUP = TF === 'daily' ? 500 : (TF === '30' ? 500 : 250);
const DIR = TF === 'daily' ? 'D:/Trading/data/etfs' : 'D:/Trading/data/etfs_bt_30m';

function load30(file) {
  const txt = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = txt.split(/\r?\n/).filter(x => x.trim());
  const head = lines[0].split(',').map(s => s.trim());
  const ix = n => head.indexOf(n);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',');
    const t = String(c[ix('时间')] || '').trim();
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(t)) continue;
    const o = +c[ix('开盘')], cl = +c[ix('收盘')], h = +c[ix('最高')], lo = +c[ix('最低')];
    const bad = !(o > 0 && isFinite(o)) || !(cl > 0 && isFinite(cl)) || !(h > 0 && isFinite(h)) || !(lo > 0 && isFinite(lo)) || h < lo;
    rows.push({ t, date: t.slice(0, 10), o, c: cl, h, l: lo, v: +c[ix('成交量')] || 0, bad });
  }
  return rows;
}
function to60(k30) {
  const out = [];
  for (let i = 0; i < k30.length; i++) {
    const a = k30[i], b = k30[i + 1];
    if (b && b.date === a.date) { out.push({ t: b.t, date: b.date, o: a.o, c: b.c, h: Math.max(a.h, b.h), l: Math.min(a.l, b.l), v: a.v + b.v, bad: a.bad || b.bad }); i++; }
    else out.push({ ...a });
  }
  return out;
}

const hist = new Map();   // lag -> count
let tot = 0, readyKgtT = 0;
const codes = fs.readdirSync(DIR).filter(f => f.endsWith('.csv')).map(f => f.replace('.csv', '')).sort();
for (const code of codes) {
  let ks;
  try {
    ks = TF === 'daily' ? L.loadETF(path.join(DIR, code + '.csv')).ks : load30(path.join(DIR, code + '.csv'));
    if (TF === 'daily') for (const k of ks) k.date = k.t;
    else if (TF === '60') ks = to60(ks);
  } catch (e) { continue; }
  if (ks.length < WARMUP + 60) continue;
  const seen = new Set();
  for (let t = WARMUP; t < ks.length; t++) {
    const res = Chan.analyze(ks.slice(0, t + 1), {});
    for (const p of res.points) {
      if (p.type !== 1 || p.level < 1 || p.level > 3) continue;
      if (p.readyK > t) { readyKgtT++; continue; }
      const key = p.level + ':' + p.readyK;
      if (seen.has(key)) continue;
      seen.add(key);
      const e = p.readyK + 1;
      if (e < WARMUP || ks[e].bad) continue;
      const lag = t - p.readyK;
      hist.set(lag, (hist.get(lag) || 0) + 1);
      tot++;
    }
  }
  process.stderr.write(TF + ' ' + code + '\n');
}
const lags = [...hist.entries()].sort((a, b) => a[0] - b[0]);
const c0 = hist.get(0) || 0, c1 = hist.get(1) || 0, c2p = tot - c0 - c1;
console.log('TF=' + TF + '  首次发现信号总数 ' + tot + '  (readyK>t 异常 ' + readyKgtT + ')');
console.log('lag=0 (干净,次日开盘可执行): ' + c0 + '  ' + (100 * c0 / tot).toFixed(1) + '%');
console.log('lag=1 (入场=发现当根开盘,盘中不可执行): ' + c1 + '  ' + (100 * c1 / tot).toFixed(1) + '%');
console.log('lag>=2 (入场价在发现之前,明确前视): ' + c2p + '  ' + (100 * c2p / tot).toFixed(1) + '%');
console.log('lag 分布(前12档): ' + lags.slice(0, 12).map(([l, n]) => l + ':' + (100 * n / tot).toFixed(1) + '%').join('  '));
console.log('lag 最大值: ' + lags[lags.length - 1][0]);
