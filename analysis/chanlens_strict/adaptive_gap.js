/* adaptive_gap.js —— 「回踩点离开中枢的距离」该用固定阈值还是自适应阈值
 *
 * 五种标尺（都只描述 gap 这一个量，换的是尺子）：
 *   S0 gap 绝对值        （人为画线，如 ≤2%）
 *   S1 gap ÷ ATR%        （离 ZG 有几个日均真实波幅）
 *   S2 gap ÷ 中枢高度     （离 ZG 有几个中枢厚度）
 *   S3 gap ÷ 日波动率     （离 ZG 有几个日收益标准差）
 *   S4 过去一年全市场 gap 的 30 分位（滚动分位，纯自适应）
 *
 * 三项检验：
 *   1) 漂移：各标尺逐年中位数的变异系数 —— 越小越不依赖年代
 *   2) 曲线：同一保留比例下哪个标尺的超额更高
 *   3) 样本外：用前段选口径，后段验证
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
const qtl = (a, p) => { const s = a.slice().sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.max(0, Math.floor((s.length - 1) * p)))]; };

const SCALES = [
  ['S0 gap 绝对值', z => z.gap],
  ['S1 gap÷ATR%', z => z.atrPct > 0 ? z.gap / z.atrPct : null],
  ['S2 gap÷中枢高度', z => z.zsRange > 0.005 ? z.gap / z.zsRange : null],
  ['S3 gap÷日波动率', z => z.sig20 > 0 ? z.gap / z.sig20 : null]
];

const outDir = path.join(__dirname, 'out');
const lines = [];
const say = s => { lines.push(s); console.log(s); };

for (const [pool, pre] of [['个股', '_stock'], ['ETF', '']]) {
  const f = path.join(outDir, 'bt_b23' + pre + '.json');
  if (!fs.existsSync(f)) { say('缺 ' + f); continue; }
  const J = JSON.parse(fs.readFileSync(f, 'utf8'));
  const B = J.rows.filter(z => z.lv === 3 && z.gap > 0 && z.r != null && z.exS != null);

  say('');
  say('################ ' + pool + ' · 三买 n=' + B.length + ' ################');

  /* ---------- 1) 漂移：逐年中位数的变异系数 ---------- */
  say('');
  say('【1】逐年中位数漂移（越小越不挑年代）');
  say('标尺'.padEnd(18) + 'min'.padStart(9) + 'max'.padStart(9) + 'max/min'.padStart(9) + '  变异系数');
  for (const [lab, fn] of SCALES) {
    const byY = {};
    for (const z of B) { const v = fn(z); if (v == null || !isFinite(v)) continue; (byY[z.date.slice(0, 4)] = byY[z.date.slice(0, 4)] || []).push(v); }
    const meds = Object.keys(byY).filter(y => byY[y].length >= 25).map(y => med(byY[y])).filter(v => v > 0);
    if (meds.length < 5) { say(lab.padEnd(18) + '样本不足'); continue; }
    const lo = Math.min(...meds), hi = Math.max(...meds);
    say(lab.padEnd(18) + F2(lo).padStart(9) + F2(hi).padStart(9) + (hi / lo).toFixed(2).padStart(9) + '  ' + (sd(meds) / mean(meds)).toFixed(2));
  }

  /* ---------- 2) 曲线：同一保留比例下的超额 ---------- */
  say('');
  say('【2】按保留比例筛选（阈值=该标尺自身分位，等价于自适应的比较）');
  say('保留比例'.padEnd(10) + SCALES.map(s => s[0].slice(0, 2).padStart(13)).join('') + '   （单元格：超额 pp）');
  const KEEPS = [0.8, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1];
  for (const keep of KEEPS) {
    let row = PCT(keep).padEnd(10);
    let cnt = '';
    for (const [lab, fn] of SCALES) {
      const vals = B.map(fn);
      const ok = vals.filter(v => v != null && isFinite(v));
      const thr = qtl(ok, keep);
      const sel = B.filter(z => { const v = fn(z); return v != null && isFinite(v) && v <= thr; });
      const e = sel.map(z => z.exS);
      row += PP(mean(e)).padStart(13);
      cnt += String(sel.length).padStart(13);
    }
    say(row);
    say('  n'.padEnd(10) + cnt);
  }

  /* ---------- 3) 滚动分位（纯自适应，无前视） ---------- */
  say('');
  say('【3】滚动分位阈值（过去 365 自然日全市场三买 gap 的 30 分位）');
  const sorted = B.slice().sort((a, b) => a.date < b.date ? -1 : a.date > b.date ? 1 : 0);
  const dayDiff = (a, b) => (new Date(a) - new Date(b)) / 86400000;
  let left = 0;
  const rollSel = [], rollInfo = [];
  for (let i = 0; i < sorted.length; i++) {
    while (left < i && dayDiff(sorted[i].date, sorted[left].date) > 365) left++;
    const win = sorted.slice(left, i).map(z => z.gap);
    if (win.length >= 30) {
      const thr = qtl(win, 0.30);
      rollInfo.push(thr);
      if (sorted[i].gap <= thr) rollSel.push(sorted[i]);
    }
  }
  const eRoll = rollSel.map(z => z.exS);
  say('  可判定样本 ' + rollInfo.length + ' / ' + sorted.length + '；入选 ' + rollSel.length +
    '（' + PCT(rollSel.length / Math.max(1, rollInfo.length)) + '）');
  say('  滚动阈值区间：' + PP(Math.min(...rollInfo)) + ' ~ ' + PP(Math.max(...rollInfo)));
  say('  滚动分位超额 ' + PP(mean(eRoll)) + '（t=' + F2(tS(eRoll)) + '）');

  // 逐年：固定 2% vs 滚动 30 分位
  say('');
  say('【4】逐年对照：固定 2% 阈值 vs 滚动 30 分位');
  say('年份    n    固定2%入选  固定2%超额    滚动入选  滚动超额     当年gap中位  当年滚动阈值');
  const rollMap = new Map();
  {
    let l2 = 0;
    for (let i = 0; i < sorted.length; i++) {
      while (l2 < i && dayDiff(sorted[i].date, sorted[l2].date) > 365) l2++;
      const win = sorted.slice(l2, i).map(z => z.gap);
      rollMap.set(sorted[i], win.length >= 30 ? qtl(win, 0.30) : null);
    }
  }
  const byY = {};
  for (const z of sorted) (byY[z.date.slice(0, 4)] = byY[z.date.slice(0, 4)] || []).push(z);
  for (const y of Object.keys(byY).sort()) {
    const s = byY[y];
    if (s.length < 25) continue;
    const f2 = s.filter(z => z.gap <= 0.02);
    const rl = s.filter(z => { const t = rollMap.get(z); return t != null && z.gap <= t; });
    const ths = s.map(z => rollMap.get(z)).filter(v => v != null);
    say(y.padEnd(6) + String(s.length).padStart(4) +
      String(f2.length).padStart(9) + PP(mean(f2.map(z => z.exS))).padStart(13) +
      String(rl.length).padStart(9) + PP(mean(rl.map(z => z.exS))).padStart(13) +
      PP(med(s.map(z => z.gap))).padStart(12) + (ths.length ? PP(mean(ths)) : '—').padStart(13));
  }

  /* ---------- 4) 样本外：前段选口径，后段验证 ---------- */
  say('');
  say('【5】样本外：2005-2015 选阈值 → 2016-2026 验证');
  const early = B.filter(z => z.date < '2016-01-01');
  const late = B.filter(z => z.date >= '2016-01-01');
  say('口径'.padEnd(22) + '前段n'.padStart(7) + '前段超额'.padStart(11) + '后段n'.padStart(7) + '后段超额'.padStart(11) + '  后段t');
  // (a) 固定 2%
  {
    const a = early.filter(z => z.gap <= 0.02), b = late.filter(z => z.gap <= 0.02);
    say('固定 gap≤2%'.padEnd(22) + String(a.length).padStart(7) + PP(mean(a.map(z => z.exS))).padStart(11) +
      String(b.length).padStart(7) + PP(mean(b.map(z => z.exS))).padStart(11) + '  ' + F2(tS(b.map(z => z.exS))));
  }
  // (b) 前段最优固定阈值（在 0.5%~8% 间扫，选前段超额最高的）
  {
    let best = null;
    for (let t = 0.005; t <= 0.081; t += 0.005) {
      const a = early.filter(z => z.gap <= t);
      if (a.length < 60) continue;
      const m = mean(a.map(z => z.exS));
      if (!best || m > best.m) best = { t, m, n: a.length };
    }
    if (best) {
      const b = late.filter(z => z.gap <= best.t);
      say(('前段最优 ' + PP(best.t)).padEnd(22) + String(best.n).padStart(7) + PP(best.m).padStart(11) +
        String(b.length).padStart(7) + PP(mean(b.map(z => z.exS))).padStart(11) + '  ' + F2(tS(b.map(z => z.exS))));
    }
  }
  // (c) 固定倍数的 ATR 标尺（前段最优倍数）
  for (const [lab, fn] of [SCALES[1], SCALES[2]]) {
    let best = null;
    const ev = early.map(fn).filter(v => v != null && isFinite(v));
    const lv = late.map(fn).filter(v => v != null && isFinite(v));
    if (ev.length < 100 || lv.length < 100) continue;
    for (let p = 0.95; p >= 0.05; p -= 0.05) {
      const t = qtl(ev, p);
      const a = early.filter(z => { const v = fn(z); return v != null && v <= t; });
      if (a.length < 60) continue;
      const m = mean(a.map(z => z.exS));
      if (!best || m > best.m) best = { p, t, m, n: a.length };
    }
    if (best) {
      const b = late.filter(z => { const v = fn(z); return v != null && v <= best.t; });
      say((lab + ' 前段最优 p' + Math.round(best.p * 100)).padEnd(22) + String(best.n).padStart(7) + PP(best.m).padStart(11) +
        String(b.length).padStart(7) + PP(mean(b.map(z => z.exS))).padStart(11) + '  ' + F2(tS(b.map(z => z.exS))));
    }
  }
}

fs.writeFileSync(path.join(outDir, 'adaptive_gap.txt'), lines.join('\n'), 'utf8');
console.log('\n已写入 out/adaptive_gap.txt');
