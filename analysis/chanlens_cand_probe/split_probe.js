/* 两个「文案/缓存」类问题的发生频率实测：
   A) 第 4 句（怎么挂）写的是建卡快照价，而 condStop 每轮推进都动
      → 统计：有多少张卡在持有期内触发价变过（用户按卡面文字挂单就会挂到旧价）
        以及价差方向（多头旧价 < 新价 = 更宽松 = 离场更晚）
   B) sigCache 对 {none:true} 是永久缓存 → 反向信号检查只有第一次有效
      → 统计：建卡后持有期内真的出现过反向信号的卡占比（这些卡本该提醒却没提醒）
   运行：node split_probe.js [30|daily]
*/
'use strict';
const fs = require('fs'), path = require('path');
const P = 'D:/Trading/plugins/chanlens/core/';
const Chan = require(P + 'chan.js');
const S = require(P + 'scanner.js').CLScanner;
const T = require(P + 'track.js').CLTrack;

const IS_DAILY = process.argv[2] === 'daily';
const DIR = IS_DAILY ? 'D:/Trading/data/etfs' : 'D:/Trading/data/etfs_bt_30m_adj';
const LIMIT = 800, STEP = IS_DAILY ? 10 : 40, FWD = IS_DAILY ? 20 : 40;

function readCSV(f) {
  const rows = fs.readFileSync(path.join(DIR, f), 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i].split(',');
    const k = { t: a[0], o: +a[1], c: +a[2], h: +a[3], l: +a[4] };
    if (isFinite(k.c) && k.c > 0) out.push(k);
  }
  return out;
}
function atr(ks, n) {
  if (!ks || ks.length < n + 1) return null;
  let sum = 0;
  for (let i = ks.length - n; i < ks.length; i++) {
    const pc = ks[i - 1].c;
    sum += Math.max(ks[i].h - ks[i].l, Math.abs(ks[i].h - pc), Math.abs(ks[i].l - pc));
  }
  return sum / n;
}
const r2 = v => Math.round(v * 100) / 100;
const pct = (x, y) => (y ? (100 * x / y).toFixed(1) + '%' : '-');

const R = {
  cards: 0,
  changed: 0,        // 触发价变过的卡
  changes: 0,        // 变化次数合计
  loose: 0,          // 变过之后「旧价更宽松」的卡（多头旧价更低 / 空头旧价更高）
  maxGapPct: 0,      // 最大价差（相对入场价）
  gapSum: 0,
  reverseSeen: 0,    // 持有期内出现反向信号的卡
  reverseFirstNone: 0 // 其中「首次检查无信号」的（= 会被永久缓存锁死）
};

fs.readdirSync(DIR).filter(f => f.endsWith('.csv')).forEach(f => {
  const all = readCSV(f);
  if (all.length < LIMIT + FWD + 10) return;
  for (let i = LIMIT - 1; i < all.length - FWD - 1; i += STEP) {
    const w0 = all.slice(i - LIMIT + 1, i + 1);
    const r0 = Chan.analyze(w0, {});
    const sig = S.pickSignal(w0, r0, { maxLag: 10 });
    if (!sig) continue;
    const plan = T.buildPlan(sig, null, IS_DAILY ? 'daily' : '30m',
      { fmtPrice: T.fmt2, atr20: atr(w0, 20) });
    const rec = {
      dir: plan.dir, entry: w0[w0.length - 1].c,
      stop: plan.stop, trail: null, condStop: plan.condStop,
      markT: sig.t, markK: sig.markK
    };
    if (rec.stop == null || rec.condStop == null) continue;
    R.cards++;
    const cond0 = rec.condStop;
    let ch = 0, rev = false, firstCheckNone = true;

    for (let j = i; j < i + FWD; j++) {
      const w = all.slice(j - LIMIT + 1, j + 1);
      const r = Chan.analyze(w, {});
      const mk = S.resolveMarkK(w, rec.markT, rec.markK);
      const rr = S.refsFor(w, r, rec.dir, rec.entry, mk);
      const tn = rec.dir > 0 ? rr.trailLow : rr.trailHigh;
      if (tn != null && (rec.trail == null || (rec.dir > 0 ? tn > rec.trail : tn < rec.trail))) rec.trail = tn;
      const a = atr(w, 20);
      const base = rec.trail != null ? rec.trail : rec.stop;
      if (base != null && a > 0) {
        const next = r2(base + (rec.dir > 0 ? -0.5 : 0.5) * a);
        if (next !== rec.condStop) { rec.condStop = next; ch++; }
      }
      /* 反向信号：与建卡方向相反的买卖点 */
      const sg = S.pickSignal(w, r, { maxLag: 10 });
      if (sg && (sg.type > 0 ? 1 : -1) !== rec.dir) rev = true;
      if (j === i) firstCheckNone = !(sg && (sg.type > 0 ? 1 : -1) !== rec.dir);
    }
    if (ch > 0) {
      R.changed++; R.changes += ch;
      const gap = rec.dir > 0 ? (cond0 - rec.condStop) : (rec.condStop - cond0);
      if (gap < 0) R.loose++;              // 旧价更宽松（多头旧价低于新价 → gap<0）
      R.gapSum += Math.abs(gap);
      R.maxGapPct = Math.max(R.maxGapPct, 100 * Math.abs(gap) / rec.entry);
    }
    if (rev) { R.reverseSeen++; if (firstCheckNone) R.reverseFirstNone++; }
  }
});

console.log(`池: ${IS_DAILY ? '日线' : '30m'}  样本卡: ${R.cards}`);
console.log(`A 触发价变过: ${R.changed} (${pct(R.changed, R.cards)})  平均变 ${(R.changes / (R.changed || 1)).toFixed(1)} 次`);
console.log(`  其中旧价更宽松(离场更晚): ${R.loose} (${pct(R.loose, R.changed)})`);
console.log(`  价差: 平均 ${(R.gapSum / (R.changed || 1)).toFixed(3)} 元 · 最大 ${R.maxGapPct.toFixed(2)}% (相对入场价)`);
console.log(`B 持有期内出现反向信号: ${R.reverseSeen} (${pct(R.reverseSeen, R.cards)})  首次检查为空(会被永久缓存): ${R.reverseFirstNone}`);
