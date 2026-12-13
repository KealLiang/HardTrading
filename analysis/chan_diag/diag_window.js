'use strict';
/* ==========================================================================
 * diag_window.js —— 两个只读检验
 *   A. 暴跌段 433~485 里到底有没有分型（判断是否引擎漏笔）
 *   B. 数据窗口敏感性：不同截止日重算，三卖何时出现、位置是否漂移
 *   C. 全样本统计：中枢内「穿越型笔」占比（中枢被趋势笔吃掉的普遍性）
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const Chan = require('D:/Trading/plugins/chanlens/core/chan.js');

const CSV = path.join(__dirname, '300413_30m.csv');
const lines = fs.readFileSync(CSV, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(x => x.trim());
const head = lines[0].split(',');
const ix = n => head.indexOf(n);
const ALL = [];
for (let i = 1; i < lines.length; i++) {
  const c = lines[i].split(',');
  const o = +c[ix('open')], h = +c[ix('high')], l = +c[ix('low')], cl = +c[ix('close')];
  if (!(o > 0 && h > 0 && l > 0 && cl > 0)) continue;
  ALL.push({ t: c[ix('datetime')], o, h, l, c: cl, v: +c[ix('volume')] || 0 });
}
const f3 = x => (x == null ? '—' : x.toFixed(3));

/* ---------------------------------------------------- A. 暴跌段分型检查 */
console.log('=== A. 暴跌段 433~485 的分型（原始分型与合并后分型）===');
const res = Chan.analyze(ALL, { showBuy: true, showSell: true });
const fr = res.fractals || [];
const inRange = fr.filter(f => f.k >= 428 && f.k <= 492);
console.log('全样本分型数 ' + fr.length + '；433~492 区间内 ' + inRange.length + ' 个：');
inRange.forEach(f => {
  console.log('  k=' + String(f.k).padStart(4) + ' ' + ALL[f.k].t.slice(5, 16) +
    '  ' + (f.type > 0 ? '顶' : '底') + '  价=' + f3(f.price) +
    '   ← 之后是否连上笔：' + (res.bis.some(b => b.endK === f.k || b.startK === f.k) ? '是' : '否'));
});
/* 逐根看 433~485 的高低点，人工判断有无「反弹后再跌破」的可成笔结构 */
console.log('');
console.log('433~492 每根 K 线高低（找图中的反抽）：');
for (let i = 433; i <= 492; i++) {
  const k = ALL[i];
  console.log('  ' + String(i).padStart(4) + ' ' + k.t.slice(5, 16) + '  H=' + f3(k.h) + '  L=' + f3(k.l) +
    '  C=' + f3(k.c));
}

/* --------------------------------------------------- B. 窗口敏感性 */
console.log('');
console.log('=== B. 窗口敏感性：三卖何时首次出现 ===');
const cuts = ['2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-23', '2026-11-24'];
for (const cut of cuts) {
  const sub = ALL.filter(k => k.t.slice(0, 10) <= cut);
  if (sub.length < 100) continue;
  const r = Chan.analyze(sub, { showBuy: true, showSell: true });
  const s3 = r.points.filter(p => p.level === 3 && p.type < 0);
  const lastZs = r.zhongshus[r.zhongshus.length - 1];
  console.log('截止 ' + cut + '（' + sub.length + ' 根）  中枢数=' + r.zhongshus.length +
    '  末中枢 ' + (lastZs ? f3(lastZs.ZD) + '~' + f3(lastZs.ZG) + ' 止于 ' + sub[lastZs.endK].t.slice(5, 16) : '—') +
    '  三卖=' + (s3.length ? s3.map(p => f3(p.price) + '@' + sub[p._k].t.slice(5, 16)).join(' / ') : '无'));
}

/* ------------------------------------- C. 中枢内「穿越型笔」的普遍性 */
console.log('');
console.log('=== C. 中枢被趋势笔吃掉的程度（全样本）===');
console.log(' 中枢  区间            笔#  方向  该笔幅度%  中枢高度%  笔幅/中枢高');
res.zhongshus.forEach((z, zi) => {
  const h = (z.ZG - z.ZD) / z.ZD * 100;
  for (let p = z.startPart; p <= z.endPart; p++) {
    const b = res.bis[p];
    if (!b) continue;
    const amp = (b.high - b.low) / b.low * 100;
    if (amp > h * 1.5) {
      console.log('  #' + zi + '   ' + f3(z.ZD) + '~' + f3(z.ZG) + '   ' + String(p).padStart(3) +
        '   ' + (b.dir > 0 ? '上' : '下') + '    ' + amp.toFixed(1).padStart(7) +
        '    ' + h.toFixed(1).padStart(7) + '    ' + (amp / h).toFixed(2).padStart(7) + '  ← 穿越型');
    }
  }
});
