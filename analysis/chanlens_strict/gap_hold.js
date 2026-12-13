/* gap_hold.js —— 三买「回抽离 ZG 的距离」× 持有期 二维矩阵
 * 目的：回答「远离中枢的三买是不是只能短打」。
 * 数据：out/bt_b23{pool}{_xN}.json 已含 gap / r / exS / rStop / mfe 字段，只做统计。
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

const XS = [3, 5, 10, 20, 60];
const BINS = [
  [0.00, 0.01, '贴住 0~1%'],
  [0.01, 0.02, '近  1~2%'],
  [0.02, 0.05, '中  2~5%'],
  [0.05, 0.10, '远  5~10%'],
  [0.10, 99.0, '远端 >10%']
];

const outDir = path.join(__dirname, 'out');
const lines = [];
const say = s => { lines.push(s); console.log(s); };

function pick(J, lo, hi) {
  return J.rows.filter(z => z.lv === 3 && z.gap > 0 && z.gap >= lo && z.gap < hi && z.r != null);
}

function stat(sub, J) {
  const r = sub.map(z => z.r);
  const ex = sub.map(z => z.exS).filter(v => v != null);
  const mfe = sub.map(z => z.mfe).filter(v => v != null);
  const rs = sub.map(z => z.rStop).filter(v => v != null);
  const w = r.filter(v => v > 0), l = r.filter(v => v <= 0);
  return {
    n: sub.length,
    m: mean(r), md: med(r),
    win: r.length ? w.length / r.length : null,
    pl: (w.length && l.length) ? mean(w) / Math.abs(mean(l)) : null,
    ex: ex.length ? mean(ex) : null, ext: tS(ex),
    rS: rs.length ? mean(rs) : null, rSmd: rs.length ? med(rs) : null,
    mfe: mfe.length ? mean(mfe) : null, mfeMd: mfe.length ? med(mfe) : null
  };
}

for (const [pool, pre] of [['个股', '_stock'], ['ETF', '']]) {
  say('');
  say('################ ' + pool + ' · 三买（gap>0）· gap 分档 × 持有期 ################');
  for (const X of XS) {
    const f = path.join(outDir, 'bt_b23' + pre + (X !== 20 ? '_x' + X : '') + '.json');
    if (!fs.existsSync(f)) { say('（缺 X=' + X + '）'); continue; }
    const J = JSON.parse(fs.readFileSync(f, 'utf8'));
    say('');
    say('--- 持有 ' + X + ' 日 · 无条件均值 ' + PP(J.gMean) + ' ---');
    say('gap 档        n     均值        中位      胜率   盈亏比   同季超额 (t)      ZG止损   浮盈均值');
    for (const [lo, hi, lab] of BINS) {
      const s = pick(J, lo, hi);
      if (s.length < 20) { say(lab.padEnd(13) + String(s.length).padStart(4) + '  (样本不足)'); continue; }
      const a = stat(s, J);
      say(lab.padEnd(13) + String(a.n).padStart(4) +
        PP(a.m).padStart(10) + PP(a.md).padStart(10) +
        PCT(a.win).padStart(8) + F2(a.pl).padStart(8) +
        PP(a.ex).padStart(11) + (a.ext == null ? '' : '(' + F2(a.ext) + ')').padStart(8) +
        PP(a.rS).padStart(11) + PP(a.mfe).padStart(10));
    }
    const all = pick(J, 0, 99);
    if (all.length) {
      const a = stat(all, J);
      say('全体'.padEnd(13) + String(a.n).padStart(4) +
        PP(a.m).padStart(10) + PP(a.md).padStart(10) +
        PCT(a.win).padStart(8) + F2(a.pl).padStart(8) +
        PP(a.ex).padStart(11) + (a.ext == null ? '' : '(' + F2(a.ext) + ')').padStart(8) +
        PP(a.rS).padStart(11) + PP(a.mfe).padStart(10));
    }
  }
}

fs.writeFileSync(path.join(outDir, 'gap_hold.txt'), lines.join('\n'), 'utf8');
say('');
say('已写入 out/gap_hold.txt');
