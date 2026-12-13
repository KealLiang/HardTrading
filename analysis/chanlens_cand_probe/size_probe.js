/* size_probe.js —— 「做多少」为什么总顶格：null 假设的实测
 * 只读分析，不改产品代码。 */
'use strict';
const fs = require('fs'), path = require('path');
global.self = global;
const Chan = require('D:/Trading/plugins/chanlens/core/chan.js');
const Scan = (() => { require('D:/Trading/plugins/chanlens/core/scanner.js'); return global.CLScanner; })();

const TF = process.argv[2] || '30';
const CAP = 50;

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
function atr20(ks, i) {
  if (i < 21) return null;
  let s = 0;
  for (let j = i - 19; j <= i; j++) {
    const tr = Math.max(ks[j].h - ks[j].l, Math.abs(ks[j].h - ks[j - 1].c), Math.abs(ks[j].l - ks[j - 1].c));
    s += tr;
  }
  return s / 20;
}

const dir = TF === '30' ? 'D:/Trading/data/etfs_bt_30m_adj' : 'D:/Trading/data/etfs';
const files = fs.readdirSync(dir).filter(f => f.endsWith('.csv')).sort();
const BP = TF === '30' ? 8 : 1;

const BUCK = { lt1: 0, lt2: 0, lt3: 0, lt5: 0, ge5: 0 };
let n = 0, capByStop = 0, capByCond = 0, capByCondR05 = 0, capByStopR05 = 0;
let sumDist = 0, sumReal = 0;

files.forEach(f => {
  const ks = loadCSV(path.join(dir, f));
  if (ks.length < 300) return;
  let cache = null, cacheJ = -1;
  for (let i = 300; i < ks.length - 1; i += BP) {
    if (i !== cacheJ) { cache = Chan.analyze(ks.slice(0, i + 1), {}); cacheJ = i; }
    const sub = ks.slice(0, i + 1);
    const sig = Scan.pickSignal(sub, cache, { maxLag: 10 });
    if (!sig) continue;
    const long = sig.type > 0;
    const stop = long ? (sig.refs && sig.refs.stopBuy) : (sig.refs && sig.refs.stopSell);
    const entry = sig.refs && sig.refs.lastClose;
    if (stop == null || entry == null) continue;
    const dist = Math.abs(entry - stop);
    if (!(dist > 0)) continue;
    const a = atr20(ks, i);
    const execStop = a ? (long ? stop - 0.5 * a : stop + 0.5 * a) : stop;
    const realDist = Math.abs(entry - execStop);
    const p = dist / entry * 100;
    const rp = realDist / entry * 100;
    n++;
    sumDist += p; sumReal += rp;
    if (p < 1) BUCK.lt1++; else if (p < 2) BUCK.lt2++; else if (p < 3) BUCK.lt3++;
    else if (p < 5) BUCK.lt5++; else BUCK.ge5++;
    if (1 / (p / 100) >= CAP) capByStop++;
    if (1 / (rp / 100) >= CAP) capByCond++;
    if (0.5 / (p / 100) >= CAP) capByStopR05++;
    if (0.5 / (rp / 100) >= CAP) capByCondR05++;
  }
});

const fpc = x => (100 * x / n).toFixed(1) + '%';
console.log(`=== ${TF}：${files.length} 只，建卡点 ${n} 个 ===`);
console.log(`止损距离（入场→失效位）分布：`);
console.log(`  <1% ${fpc(BUCK.lt1)}   1~2% ${fpc(BUCK.lt2)}   2~3% ${fpc(BUCK.lt3)}   3~5% ${fpc(BUCK.lt5)}   >5% ${fpc(BUCK.ge5)}`);
console.log(`  平均 ${(sumDist / n).toFixed(2)}%   按条件单算平均 ${(sumReal / n).toFixed(2)}%`);
console.log(`\n顶格（>=${CAP}%）的比例：`);
console.log(`  R=1% 按失效位 : ${fpc(capByStop)}`);
console.log(`  R=1% 按条件单 : ${fpc(capByCond)}`);
console.log(`  R=0.5% 按失效位: ${fpc(capByStopR05)}`);
console.log(`  R=0.5% 按条件单: ${fpc(capByCondR05)}`);
