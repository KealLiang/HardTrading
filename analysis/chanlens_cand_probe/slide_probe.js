/* 滑动窗口诊断：TRACK_LIMIT=800 固定窗口下，rec.markK（下标）会漂移吗？
 * 以及 bars = ks.length - 1 - startK 会不会冻住？
 *
 * 口径完全照 advanceTrackState：
 *   bars    = ks.length - 1 - startK   (startK = rec.markK)
 *   trail   = refsFor(ks, res, dir, entry, markK)
 * 对比「按时间戳重新定位 markK」的结果。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const P = 'D:/Trading/plugins/chanlens/core/';
const Chan = require(P + 'chan.js');
const S = require(P + 'scanner.js').CLScanner;
const LIMIT = 800;

function load(file) {
  const rows = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  return rows.slice(1).map(l => {
    const a = l.split(',');
    return { t: a[0], o: +a[1], c: +a[2], h: +a[3], l: +a[4], v: +a[5] };
  }).filter(k => k.c > 0);
}

const dir30 = 'D:/Trading/data/etfs_bt_30m_adj';
const files = fs.readdirSync(dir30).filter(f => f.endsWith('.csv'));

let nCards = 0, nTrailDiff = 0, nTrailWorse = 0, nBarsFrozen = 0;
const samples = [];

for (const f of files) {
  const ks = load(path.join(dir30, f));
  for (let i = 1000; i < ks.length - 90; i += 40) {
    const win0 = ks.slice(i - LIMIT + 1, i + 1);
    if (win0.length < LIMIT) continue;
    const res0 = Chan.analyze(win0, {});
    const sig = S.pickSignal(win0, res0, { maxLag: 10 });
    if (!sig || sig.markK == null) continue;
    const markT = win0[sig.markK].t;
    const dir = sig.type > 0 ? 1 : -1;
    const entry = win0[win0.length - 1].c;
    const oldK = sig.markK;
    nCards++;

    for (const h of [10, 40, 80]) {
      const j = i + h;
      if (j >= ks.length) continue;
      const win1 = ks.slice(j - LIMIT + 1, j + 1);
      const res1 = Chan.analyze(win1, {});
      const idx = win1.findIndex(k => k.t === markT);
      const barsOld = win1.length - 1 - oldK;
      const barsNew = (idx >= 0 ? win1.length - 1 - idx : win1.length - 1);

      const a = S.refsFor(win1, res1, dir, entry, oldK);
      const b = S.refsFor(win1, res1, dir, entry, idx >= 0 ? idx : 0);
      const tOld = dir > 0 ? a.trailLow : a.trailHigh;
      const tNew = dir > 0 ? b.trailLow : b.trailHigh;

      if (barsNew !== barsOld) nBarsFrozen++;
      if (tOld !== tNew) {
        nTrailDiff++;
        // 多头动盈更高 = 更乐观（危险）—— 用旧下标往往吸进了信号之前的结构
        const worse = dir > 0 ? (tOld > tNew) : (tOld < tNew);
        if (worse) nTrailWorse++;
        if (samples.length < 6) samples.push({ f, h, dir, oldK, idx, barsOld, barsNew, tOld, tNew, worse });
      }
    }
  }
}

console.log(`建卡点 ${nCards} 个（30m，窗口恒 800 根）`);
console.log(`bars 随窗口滑动而变化的比例：${(100 * nBarsFrozen / (nCards * 3)).toFixed(1)}%`);
console.log(`动盈因下标漂移而不一致：${nTrailDiff} 次，其中旧下标更乐观（危险）${nTrailWorse} 次`);
console.log('\n样例：');
samples.forEach(s => console.log(JSON.stringify(s)));
