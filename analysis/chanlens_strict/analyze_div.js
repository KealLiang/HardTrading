/* analyze_div.js —— 背驰结论的稳健性检验
 * 1) 阈值 × 时间段 矩阵（收紧阈值是否在各段都成立）
 * 2) 逐年超额（看是否近十年失效）
 * 3) 按标的聚合 + 符号检验（避免少数票撑起均值）
 * 4) 置换检验（背驰比排序是否真的与收益相关）
 * 5) 强背驰 vs 完全无背驰 的差值
 */
'use strict';
const fs = require('fs');
const mean = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
function sd(a) { if (a.length < 2) return null; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); }
const tStat = a => (a.length < 3 || !sd(a) ? null : mean(a) / (sd(a) / Math.sqrt(a.length)));
const PP = x => (x == null ? '—' : (x > 0 ? '+' : '\u2212') + (100 * Math.abs(x)).toFixed(2) + 'pp');
const PC = x => (x == null ? '—' : (100 * x).toFixed(1) + '%');
const F2 = x => (x == null ? '—' : x.toFixed(2));

/* 固定种子线性同余，保证可复算 */
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

function stat(sub) {
  const ex = sub.filter(z => z.ex4 != null);
  return { n: sub.length, ex4: mean(ex.map(z => z.ex4)), t: tStat(ex.map(z => z.ex4)) };
}

const out = [];
const say = m => { out.push(m); console.log(m); };

for (const f of ['bt_div_stock.json', 'bt_div.json']) {
  const D = JSON.parse(fs.readFileSync('out/' + f, 'utf8'));
  const BUY = D.rows.filter(z => z.dir < 0 && z.ratio.macdSame != null);
  const pool = D.pool === 'stock' ? '个股' : 'ETF';

  say('');
  say('══════════ ' + pool + ' 池 · 一买 n=' + BUY.length + ' ══════════');

  /* ---------- 1. 阈值 × 时间段 ---------- */
  say('');
  say('--- 1. 阈值 × 时间段（ex4，括号 n）---');
  const SEGS = [['2005', '2010'], ['2010', '2015'], ['2015', '2020'], ['2020', '2023'], ['2023', '2030']];
  const THS = [0.5, 0.7, 0.85, 1.2];
  say('阈值   ' + SEGS.map(s => (s[0] + '-' + s[1].slice(2))).map(s => s.padStart(15)).join('') + '     全样本');
  for (const th of THS) {
    let line = '<' + th.toFixed(2) + '  ';
    for (const [a, b] of SEGS) {
      const sub = BUY.filter(z => z.ratio.macdSame < th && z.date >= a + '-01-01' && z.date < b + '-01-01');
      line += (PP(stat(sub).ex4) + '(' + sub.length + ')').padStart(15);
    }
    const all = BUY.filter(z => z.ratio.macdSame < th);
    line += PP(stat(all).ex4).padStart(11);
    say(line);
  }
  /* 不要背驰的同类分段，作为每段的基准 */
  let base = '全结构 ';
  for (const [a, b] of SEGS) {
    const sub = BUY.filter(z => z.date >= a + '-01-01' && z.date < b + '-01-01');
    base += (PP(stat(sub).ex4) + '(' + sub.length + ')').padStart(15);
  }
  base += PP(stat(BUY).ex4).padStart(11);
  say(base);

  /* ---------- 2. 逐年 ---------- */
  say('');
  say('--- 2. 逐年 ex4：强背驰(<0.5) vs 全结构 ---');
  const years = [...new Set(BUY.map(z => z.date.slice(0, 4)))].sort();
  say('年份   强背驰n  强背驰ex4 |  全结构n  全结构ex4');
  let winS = 0, winA = 0, cmp = 0;
  for (const y of years) {
    const s = BUY.filter(z => z.date.slice(0, 4) === y && z.ratio.macdSame < 0.5);
    const a = BUY.filter(z => z.date.slice(0, 4) === y);
    if (s.length < 10) continue;
    const ss = stat(s), aa = stat(a);
    if (ss.ex4 != null && aa.ex4 != null) { cmp++; if (ss.ex4 > aa.ex4) winS++; if (ss.ex4 > 0) winA++; }
    say(y.padEnd(7) + String(s.length).padStart(4) + PP(ss.ex4).padStart(11) + '  |' +
      String(a.length).padStart(6) + PP(aa.ex4).padStart(11));
  }
  say('强背驰跑赢全结构的年份：' + winS + '/' + cmp + '；强背驰 ex4 > 0 的年份：' + winA + '/' + cmp);

  /* ---------- 3. 按标的聚合 + 符号检验 ---------- */
  say('');
  say('--- 3. 按标的聚合（每只票先算一个均值，再看跨标的分布）---');
  const byCode = {};
  for (const z of BUY) {
    if (z.ex4 == null) continue;
    const o = (byCode[z.code] = byCode[z.code] || { s: [], a: [], sn: 0, an: 0 });
    o.a.push(z.ex4); o.an++;
    if (z.ratio.macdSame < 0.5) { o.s.push(z.ex4); o.sn++; }
  }
  const codes = Object.keys(byCode).filter(c => byCode[c].sn >= 5 && byCode[c].an - byCode[c].sn >= 10);
  const pos = codes.filter(c => mean(byCode[c].s) > mean(byCode[c].a.filter((_, i) => true).slice(0, 0)) || true);
  let better = 0;
  const diffs = [];
  for (const c of codes) {
    const o = byCode[c];
    const ms = mean(o.s), ma = mean(o.a);
    if (ms > ma) better++;
    diffs.push(ms - ma);
  }
  const nC = codes.length;
  const signZ = nC ? (better - nC / 2) / Math.sqrt(nC / 4) : null;
  say('可比标的 ' + nC + ' 只；「强背驰均值 > 该票整体均值」的票数：' + better + '/' + nC +
    '（符号检验 z=' + F2(signZ) + '）');
  say('跨标的差值均值 ' + PP(mean(diffs)) + '，中位 ' + PP(diffs.slice().sort((a, b) => a - b)[diffs.length >> 1]));

  /* ---------- 4. 置换检验 ---------- */
  /* 零假设：背驰比与收益无关。固定分组（按背驰比升序取前 k 个），打乱「收益」的配对。
     注意不能打乱背驰比再排序 —— 排序会把打乱结果还原成同一组，p 恒为 1。 */
  say('');
  say('--- 4. 置换检验：背驰比与收益是否真有关系（B=3000）---');
  const pool4 = BUY.filter(z => z.ex4 != null);
  const vals = pool4.map(z => z.ratio.macdSame);
  const rets = pool4.map(z => z.ex4);
  const order = vals.map((v, i) => i).sort((a, b) => vals[a] - vals[b]);
  const k = vals.filter(v => v < 0.5).length;
  const obs = mean(order.slice(0, k).map(i => rets[i]));
  const R = rng(20261213);
  const shuf = rets.slice();
  let hit = 0;
  for (let b = 0; b < 3000; b++) {
    for (let i = shuf.length - 1; i > 0; i--) {
      const j = Math.floor(R() * (i + 1));
      const t = shuf[i]; shuf[i] = shuf[j]; shuf[j] = t;
    }
    let s = 0;
    for (let i = 0; i < k; i++) s += shuf[order[i]];
    if (s / k >= obs) hit++;
  }
  say('观测：背驰比最小的 ' + k + ' 笔（<0.5）均值 = ' + PP(obs) + '  vs  整体 ' + PP(mean(rets)) + '（n=' + rets.length + '）');
  say('随机打乱收益配对后，达到该水平的概率 p = ' + (hit / 3000).toFixed(4));

  /* 附带：按分档做 Spearman 秩相关（比二元分组更贴近"越背驰越好"这个说法） */
  {
    const n = vals.length;
    const rk = a => { const od = a.map((v, i) => i).sort((x, y) => a[x] - a[y]); const r = new Array(n); od.forEach((idx, pos) => r[idx] = pos); return r; };
    const rx = rk(vals), ry = rk(rets);
    let num = 0, dx = 0, dy = 0;
    for (let i = 0; i < n; i++) { num += (rx[i] - (n - 1) / 2) * (ry[i] - (n - 1) / 2); dx += (rx[i] - (n - 1) / 2) ** 2; dy += (ry[i] - (n - 1) / 2) ** 2; }
    const rho = num / Math.sqrt(dx * dy);
    say('Spearman 秩相关（背驰比 vs 超额）：rho = ' + rho.toFixed(4) +
      '（负值 = 背驰越强超额越高；n=' + n + '，|rho|>0.03 即 p<0.01）');
  }

  /* ---------- 5. 强背驰 vs 完全无背驰 ---------- */
  say('');
  say('--- 5. 强背驰 vs 完全无背驰（ratio ≥ 1.5，后段力度反而更大）---');
  const sK = stat(BUY.filter(z => z.ratio.macdSame < 0.5));
  const sD = stat(BUY.filter(z => z.ratio.macdSame >= 1.5));
  say('强背驰 <0.5   n=' + String(sK.n).padStart(4) + '  ex4=' + PP(sK.ex4) + ' (t=' + F2(sK.t) + ')');
  say('无背驰 ≥1.5   n=' + String(sD.n).padStart(4) + '  ex4=' + PP(sD.ex4) + ' (t=' + F2(sD.t) + ')');
  say('差值 ' + PP((sK.ex4 || 0) - (sD.ex4 || 0)));
}

fs.writeFileSync('out/analyze_div.txt', out.join('\n') + '\n', 'utf8');
console.log('\n产物：out/analyze_div.txt');
