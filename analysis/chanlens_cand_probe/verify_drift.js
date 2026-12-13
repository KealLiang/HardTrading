/* verify_drift.js —— 抽查「点没了」到底发生了什么（防定位 bug 造成的假结论） */
'use strict';
const fs = require('fs'), path = require('path');
global.self = global;
const Chan = require('D:/Trading/plugins/chanlens/core/chan.js');
const Scan = (() => { require('D:/Trading/plugins/chanlens/core/scanner.js'); return global.CLScanner; })();

function num(v) { const x = parseFloat(v); return isFinite(x) ? x : NaN; }
function loadCSV(file) {
  const txt = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = txt.split(/\r?\n/).filter(l => l.trim());
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',');
    const o = num(c[1]), cl = num(c[2]), h = num(c[3]), l = num(c[4]);
    if (![o, h, l, cl].every(isFinite) || cl <= 0) continue;
    rows.push({ t: String(c[0]).trim(), o, h, l, c: cl });
  }
  return rows;
}
function anchorOf(p) {
  const ex = p.extra || {};
  if (p.level === 1) return p.price;
  if (p.level === 2) return (ex.b1 != null ? ex.b1 : p.price);
  return p.type > 0 ? (ex.zsZG != null ? ex.zsZG : null) : (ex.zsZD != null ? ex.zsZD : null);
}
const fmt = p => `L${p.level}${p.type > 0 ? '买' : '卖'} price=${p.price} anchor=${anchorOf(p)} _k=${p._k} t=${p._t || ''} confirmed=${!!p.confirmed}`;

const file = 'D:/Trading/data/etfs_bt_30m_adj/159207.csv';
const ks = loadCSV(file);
function at(j) {
  const sub = ks.slice(0, j + 1);
  const res = Chan.analyze(sub, {});
  return { sub, res };
}
let shown = 0;
for (let i = 320; i < ks.length - 20 && shown < 3; i += 8) {
  const s0 = at(i);
  const sig = Scan.pickSignal(s0.sub, s0.res, { maxLag: 10 });
  if (!sig) continue;
  const p0 = s0.res.points.find(p => p._k === sig.markK);
  if (!p0) continue;
  const t0 = s0.sub[p0._k].t;
  const sd = p0.type > 0 ? 1 : -1;
  const s1 = at(i + 8);
  const t1 = s1.sub[p0._k] ? s1.sub[p0._k].t : '(下标越界)';
  const same = (s1.res.points || []).filter(p => (sd > 0 ? p.type > 0 : p.type < 0));
  const stillThere = same.find(p => s1.sub[p._k] && s1.sub[p._k].t === t0);
  if (stillThere) continue;       // 只看「点没了」的案例
  shown++;
  console.log(`\n########## 案例 ${shown}：i=${i} (${s0.sub[i].t}) ##########`);
  console.log('建卡时：', fmt(Object.assign({ _t: t0 }, p0)));
  console.log('  _k 稳定性检查：t0 =', t0, '| 1d 后同一 _k 的时间 =', t1, t1 === t0 ? '(一致)' : '(不一致!)');
  console.log('  anchor0 =', anchorOf(p0), '  readyK =', p0.readyK, '_k =', p0._k);
  console.log('1d 后同向点共', same.length, '个：');
  same.slice(-6).forEach(p => console.log('   ', fmt(Object.assign({ _t: (s1.sub[p._k] || {}).t }, p))));
  console.log('1d 后该级别点数：', JSON.stringify(
    s1.res.points.reduce((a, p) => { const k = 'L' + p.level + (p.type > 0 ? 'B' : 'S'); a[k] = (a[k] || 0) + 1; return a; }, {})));
  console.log('建卡时该级别点数：', JSON.stringify(
    s0.res.points.reduce((a, p) => { const k = 'L' + p.level + (p.type > 0 ? 'B' : 'S'); a[k] = (a[k] || 0) + 1; return a; }, {})));
}
if (!shown) console.log('没有找到「点没了」的案例（说明定位逻辑或结论需要复核）');
