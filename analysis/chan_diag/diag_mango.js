'use strict';
/* ==========================================================================
 * diag_mango.js —— 300413 芒果超媒 30分钟 缠论信号诊断（只读，不改引擎）
 *   用途：解释「为什么某个位置没有出现三卖 / 一买」
 *   运行：node diag_mango.js [csv路径]
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const Chan = require('D:/Trading/plugins/chanlens/core/chan.js');

const CSV = process.argv[2] || path.join(__dirname, '300413_30m.csv');

function load(csv) {
  const lines = fs.readFileSync(csv, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(x => x.trim());
  const head = lines[0].split(',');
  const ix = n => head.indexOf(n);
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',');
    const t = c[ix('datetime')];
    const o = +c[ix('open')], h = +c[ix('high')], l = +c[ix('low')], cl = +c[ix('close')];
    if (!(o > 0 && h > 0 && l > 0 && cl > 0)) continue;
    out.push({ t, o, h, l, c: cl, v: +c[ix('volume')] || 0 });
  }
  return out;
}

const ks = load(CSV);
const f2 = x => (x == null ? '—' : x.toFixed(3));
const dts = k => (k != null && ks[k] ? ks[k].t.slice(5, 16) : '?');

console.log('样本：' + ks.length + ' 根 30m，' + ks[0].t + ' ~ ' + ks[ks.length - 1].t);
console.log('价格区间：' + f2(Math.min(...ks.map(k => k.l))) + ' ~ ' + f2(Math.max(...ks.map(k => k.h))));
console.log('');

const res = Chan.analyze(ks, { showBuy: true, showSell: true });

/* ---------------------------------------------------------------- 中枢 */
console.log('=== 中枢（共 ' + res.zhongshus.length + ' 个）===');
console.log(' #   起K        止K        时间区间                      ZG       ZD      高度%  含笔数');
res.zhongshus.forEach((z, i) => {
  const sk = z.startK != null ? z.startK : z.sK;
  const ek = z.endK != null ? z.endK : z.eK;
  console.log(
    String(i).padStart(2) + '  ' +
    String(sk).padStart(6) + '  ' +
    String(ek).padStart(6) + '   ' +
    (dts(sk) + ' ~ ' + dts(ek)).padEnd(26) + '  ' +
    f2(z.ZG).padStart(7) + '  ' + f2(z.ZD).padStart(7) + '  ' +
    (((z.ZG - z.ZD) / z.ZD) * 100).toFixed(1).padStart(5) + '  ' +
    String((z.endPart - z.startPart + 1)).padStart(4)
  );
});
console.log('');

/* ------------------------------------------------------------------ 笔 */
console.log('=== 笔（共 ' + res.bis.length + ' 笔，只列 24 以上区间）===');
console.log(' #   方向  起K    止K    起时间          止时间          起点     终点     幅度%');
res.bis.forEach((b, i) => {
  const hi = Math.max(b.high, b.low), lo = Math.min(b.high, b.low);
  if (hi < 23) return;
  console.log(
    String(i).padStart(2) + '   ' + (b.dir > 0 ? '上' : '下') + '   ' +
    String(b.startK).padStart(4) + '  ' + String(b.endK).padStart(4) + '  ' +
    dts(b.startK).padEnd(14) + '  ' + dts(b.endK).padEnd(14) + '  ' +
    f2(b.startPrice != null ? b.startPrice : (b.dir > 0 ? b.low : b.high)).padStart(7) + '  ' +
    f2(b.dir > 0 ? b.high : b.low).padStart(7) + '  ' +
    (((b.high - b.low) / b.low) * 100).toFixed(1).padStart(6)
  );
});
console.log('');

/* -------------------------------------------------------------- 背驰 */
console.log('=== 背驰（共 ' + res.divergences.length + ' 个）===');
res.divergences.forEach((d, i) => {
  console.log('  ' + String(i).padStart(2) + '  ' + (d.type > 0 ? '底背驰' : '顶背驰') +
    '  targetK=' + String(d.targetK).padStart(4) + ' (' + dts(d.targetK) + ')' +
    '  价=' + f2(d.targetPrice) + '  readyK=' + String(d.readyK).padStart(4) +
    '  力度比=' + (d.ratio != null ? d.ratio.toFixed(3) : '—') + '  依据=' + (d.basis || '—'));
});
console.log('');

/* ------------------------------------------------------------ 买卖点 */
console.log('=== 买卖点（共 ' + res.points.length + ' 个）===');
console.log(' 级别 类型  K     时间          价格      readyK  说明');
res.points.forEach(p => {
  const ty = p.type > 0 ? '买' : '卖';
  console.log('  ' + String(p.level) + '类' + ty + '  ' +
    String(p._k).padStart(4) + '  ' + dts(p._k).padEnd(14) + '  ' +
    f2(p.price).padStart(7) + '  ' + String(p.readyK).padStart(5) + '   ' + p.note +
    (p.extra && p.extra.zsZG != null ? '  [中枢 ' + f2(p.extra.zsZD) + '~' + f2(p.extra.zsZG) + ']' : ''));
});

/* ---------------------------------------------- 定点排查：32 与 24.4 */
function probe(loP, hiP, lab) {
  console.log('');
  console.log('=== 定点排查：价格落在 ' + loP + '~' + hiP + ' 的 K 线 / 笔 / 中枢 ===');
  const idx = [];
  ks.forEach((k, i) => { if (k.l <= hiP && k.h >= loP) idx.push(i); });
  if (!idx.length) { console.log('  无'); return; }
  console.log('  K 线：' + idx[0] + ' ~ ' + idx[idx.length - 1] + '（' + idx.length + ' 根）' +
    '  ' + dts(idx[0]) + ' ~ ' + dts(idx[idx.length - 1]));
  res.bis.forEach((b, i) => {
    const bh = b.high, bl = b.low;
    if (bh >= loP && bl <= hiP) {
      console.log('  笔#' + i + ' ' + (b.dir > 0 ? '上' : '下') + ' ' + dts(b.startK) + '→' + dts(b.endK) +
        '  ' + f2(bl) + '~' + f2(bh));
    }
  });
  res.zhongshus.forEach((z, i) => {
    if (z.ZG >= loP && z.ZD <= hiP) {
      console.log('  中枢#' + i + ' ' + f2(z.ZD) + '~' + f2(z.ZG) + ' ' + dts(z.startK) + '~' + dts(z.endK));
    }
  });
}
probe(31.0, 33.5, '绿箭头');
probe(24.0, 25.2, '红箭头');
