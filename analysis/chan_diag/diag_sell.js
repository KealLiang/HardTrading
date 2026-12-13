'use strict';
/* ==========================================================================
 * diag_sell.js —— 三类卖点的「迟到程度」与后验表现（只读，复用已有 pack）
 *   1) 信号价相对中枢下沿 ZD 的跌幅 = 迟到程度
 *   2) 信号后 5/10/20 日收益，与「同票全区间均值」对照
 *   3) 按迟到程度分档，看迟到越多是否越无效
 * ========================================================================== */
const fs = require('fs');
const path = require('path');

const FEE = 0.001;
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;
const sd = a => { const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const tOf = a => a.length > 2 ? mean(a) / (sd(a) / Math.sqrt(a.length)) : null;
const P = x => (x == null ? '—' : (x > 0 ? '+' : '\u2212') + (100 * Math.abs(x)).toFixed(2) + 'pp');
const F = (x, n = 2) => (x == null ? '—' : x.toFixed(n));

function run(file, label) {
  if (!fs.existsSync(file)) { console.log('缺 ' + file); return; }
  const d = JSON.parse(fs.readFileSync(file, 'utf8'));
  const rows = [];
  let baseAll = [];

  for (const p of d.packs) {
    const n = p.n;
    /* 全区间基线：每根可交易 bar 买入持 20 日 */
    for (let i = p.warmup; i + 20 < n; i++) {
      if (p.o[i + 1] > 0) baseAll.push(p.c[i + 20] / p.o[i + 1] - 1 - FEE);
    }
    for (const s of p.sell) {
      if (s.level !== 3) continue;
      const e = s.discT + 1;
      if (e + 20 > n - 1) continue;
      if (p.bad && p.bad[e]) continue;
      const entry = p.o[e];
      if (!(entry > 0)) continue;
      const r5 = p.c[Math.min(e + 5, n - 1)] / entry - 1 - FEE;
      const r10 = p.c[Math.min(e + 10, n - 1)] / entry - 1 - FEE;
      const r20 = p.c[e + 20] / entry - 1 - FEE;
      /* 迟到程度：信号高点低于中枢下沿的百分比（用信号价 vs 当时参照 ZD） */
      const zd = s.zsZD;
      const late = (zd && s.price) ? (zd - s.price) / zd : null;
      rows.push({ code: p.code, discT: s.discT, date: p.dates[s.discT], price: s.price, zd, late, r5, r10, r20 });
    }
  }

  const b = mean(baseAll);
  console.log('');
  console.log('\u2550\u2550\u2550 ' + label + ' 三卖 n=' + rows.length + ' \u2550\u2550\u2550');
  console.log('  同票全区间基线（随便买持 20 日）：' + P(b) + '  n=' + baseAll.length);
  if (!rows.length) return;

  for (const [k, lab] of [['r5', '5 日'], ['r10', '10 日'], ['r20', '20 日']]) {
    const v = rows.map(z => z[k]);
    const ex = v.map(x => x - b);
    console.log('  三卖后 ' + lab.padEnd(5) + '绝对 ' + P(mean(v)).padStart(9) +
      '  超额 ' + P(mean(ex)).padStart(9) + '  t=' + F(tOf(ex)).padStart(6) +
      '  下跌占比 ' + (100 * v.filter(x => x < 0).length / v.length).toFixed(1) + '%');
  }

  /* 迟到程度分档 */
  const withLate = rows.filter(z => z.late != null);
  if (withLate.length >= 20) {
    const vs = withLate.map(z => z.late).slice().sort((a, b2) => a - b2);
    const q = x => vs[Math.floor((vs.length - 1) * x)];
    const cuts = [q(1 / 3), q(2 / 3)];
    console.log('  迟到分档（信号价低于中枢下沿的幅度）：');
    const bins = [[-9, cuts[0], '轻（<=' + (100 * cuts[0]).toFixed(1) + '%）'],
                  [cuts[0], cuts[1], '中'],
                  [cuts[1], 9, '重（>' + (100 * cuts[1]).toFixed(1) + '%）']];
    for (const [a, c, lab] of bins) {
      const s = withLate.filter(z => z.late >= a && z.late < c);
      if (s.length < 8) { console.log('    ' + lab + ' 样本不足(' + s.length + ')'); continue; }
      const v = s.map(z => z.r20), ex = v.map(x => x - b);
      console.log('    ' + lab.padEnd(22) + 'n=' + String(s.length).padStart(3) +
        '  20日绝对 ' + P(mean(v)).padStart(9) + '  超额 ' + P(mean(ex)).padStart(9) +
        '  t=' + F(tOf(ex)).padStart(6));
    }
  }
}

run(path.join(__dirname, '..', 'chanlens_strict', 'tmp', 'pack_daily_stock.json'), '个股日线');
run(path.join(__dirname, '..', 'chanlens_strict', 'tmp', 'pack_daily.json'), 'ETF 日线');
