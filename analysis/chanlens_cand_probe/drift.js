/* ==========================================================================
 * drift.js —— 「建卡之后，信号点到底多久变一次」实测
 *
 * 两个口径对比：
 *   口径A（错的那个）：拿「最近一个买点」的 anchor（= pickSignal 的 stopBuy）去比。
 *                     上涨里出现二买/三买，最近买点就换了 → 天天变。
 *   口径B（用户要的那个）：定点复查 —— 建卡时那个点（按 K 线时间戳定位），
 *                     后续还在不在、anchor 有没有变。只有被新低推翻才算变。
 *
 * 输出「建卡后第 N 个交易日内首次变化的比例」，以及 A 变了但 B 没变的噪音率。
 * 用法： node drift.js [30|daily] [--all]
 * ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');

global.self = global;
const Chan = require('D:/Trading/plugins/chanlens/core/chan.js');
const Scan = (() => { require('D:/Trading/plugins/chanlens/core/scanner.js'); return global.CLScanner; })();

const TF = process.argv[2] || '30';
const ALL = process.argv.indexOf('--all') >= 0;
const MAX_LAG = 10;

function num(v) { const x = parseFloat(v); return isFinite(x) ? x : NaN; }
function loadCSV(file) {
  const txt = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = txt.split(/\r?\n/).filter(l => l.trim());
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',');
    const ts = String(c[0]).trim();
    const o = num(c[1]), cl = num(c[2]), h = num(c[3]), l = num(c[4]);
    if (![o, h, l, cl].every(isFinite) || cl <= 0) continue;
    rows.push({ t: ts, o, h, l, c: cl });
  }
  return rows;
}

/* anchorOf：与 core/scanner.js 同一口径 */
function anchorOf(p) {
  const ex = p.extra || {};
  if (p.level === 1) return p.price;
  if (p.level === 2) return (ex.b1 != null ? ex.b1 : p.price);
  return p.type > 0 ? (ex.zsZG != null ? ex.zsZG : null)
                    : (ex.zsZD != null ? ex.zsZD : null);
}

function lastPointOf(pts, type) {
  let best = null;
  pts.forEach(p => {
    if (type > 0 ? !(p.type > 0) : !(p.type < 0)) return;
    if (!best || p._k > best._k) best = p;
  });
  return best;
}

const BARS_PER_DAY = TF === '30' ? 8 : 1;
const HORIZONS = TF === '30' ? [1, 3, 5, 10] : [1, 3, 5, 10];  // 天

function dirOf() { return 0; }

const dir = TF === '30'
  ? 'D:/Trading/data/etfs_bt_30m_adj'
  : 'D:/Trading/data/etfs';
let files = fs.readdirSync(dir).filter(f => f.endsWith('.csv')).sort();
if (!ALL) files = files.slice(0, 8);

const T = {};   // horizon -> {n, aChange, bChange, aOnly}
HORIZONS.forEach(h => { T[h] = { n: 0, aChange: 0, bChange: 0, aOnly: 0 }; });
const TC = {};  // 按 confirmed 分层：'c' | 'u'，结构同上
['c', 'u'].forEach(k => { TC[k] = {}; HORIZONS.forEach(h => { TC[k][h] = { n: 0, bChange: 0 }; }); });
const TL = {};  // 口径B 变化按松紧分层：'loose' 变松（危险）| 'tight' 变紧 | 'gone' 点没了
['loose', 'tight', 'gone'].forEach(k => { TL[k] = {}; HORIZONS.forEach(h => { TL[k][h] = 0; }); });
const MAG = {}; // 变化幅度分布
['lt0.25', 'lt0.5', 'lt1', 'ge1'].forEach(k => { MAG[k] = {}; HORIZONS.forEach(h => { MAG[k][h] = 0; }); });
let totalCards = 0, levels = {};   // 建卡时的级别分布
let firstSeen = 0, day1Churn = 0, unconf = 0;

files.forEach(f => {
  const code = f.replace('.csv', '');
  const ks = loadCSV(path.join(dir, f));
  if (ks.length < 400) { console.log(`skip ${code} ${ks.length}`); return; }

  const cache = {};
  function at(j) {
    if (cache[j]) return cache[j];
    const sub = ks.slice(0, j + 1);
    const res = Chan.analyze(sub, {});
    cache[j] = { sub, res };
    return cache[j];
  }

  const step = BARS_PER_DAY;
  const seen = {};      // 同一信号点只建一次卡（首次出现）—— 贴近真实：用户看到信号才追
  let localCards = 0;
  for (let i = 300; i < ks.length - BARS_PER_DAY * 10 - 1; i += step) {
    const s0 = at(i);
    const sig = Scan.pickSignal(s0.sub, s0.res, { maxLag: MAX_LAG });
    if (!sig) continue;
    const p0 = s0.res.points.find(p => p._k === sig.markK);
    if (!p0) continue;
    const a0 = anchorOf(p0);
    if (a0 == null) continue;
    const t0 = s0.sub[p0._k].t;
    const sd = p0.type > 0 ? 1 : -1;
    const key = sd + '|' + t0;
    if (seen[key]) continue;     // 已经为这个点建过卡
    seen[key] = 1;
    localCards++;
    levels[sig.level] = (levels[sig.level] || 0) + 1;
    const conf = !!p0.confirmed;
    const ck = conf ? 'c' : 'u';
    firstSeen++;
    if (!conf) unconf++;

    HORIZONS.forEach(h => {
      const j = Math.min(i + h * BARS_PER_DAY, ks.length - 1);
      const s1 = at(j);
      const pts = s1.res.points || [];

      /* 口径B：定点 —— 同一根 K（按时间戳）上还有没有同向点，anchor 是否一致 */
      let pb = null;
      for (const p of pts) {
        const k = s1.sub[p._k];
        if (!k || k.t !== t0) continue;
        if (sd > 0 ? !(p.type > 0) : !(p.type < 0)) continue;
        pb = p; break;
      }
      const bChange = !pb || anchorOf(pb) !== a0;

      /* 口径A：最近一个同向买/卖点的 anchor 是否还是 a0 */
      const pA = lastPointOf(pts, sd);
      const aChange = !pA || anchorOf(pA) !== a0;

      const t = T[h];
      t.n++;
      if (aChange) t.aChange++;
      if (bChange) t.bChange++;
      if (aChange && !bChange) t.aOnly++;
      TC[ck][h].n++;
      if (bChange) TC[ck][h].bChange++;
      if (bChange) {
        let kind = 'gone';
        if (pb) {
          const a1 = anchorOf(pb);
          if (a1 == null) kind = 'gone';
          else if (sd > 0 ? a1 < a0 : a1 > a0) kind = 'loose';   // 多头失效位下移 = 变松
          else kind = 'tight';
        }
        TL[kind][h]++;
        /* 变化幅度：点没了/移动时，用「最近同向点」的新 anchor 与 a0 比 */
        const pn = lastPointOf(pts, sd);
        const an = pn ? anchorOf(pn) : null;
        if (an != null && a0) {
          const rel = Math.abs(an - a0) / a0;
          const bk = rel < 0.0025 ? 'lt0.25' : rel < 0.005 ? 'lt0.5' : rel < 0.01 ? 'lt1' : 'ge1';
          MAG[bk][h]++;
        }
      }
    });
  }
  totalCards += localCards;
  console.log(`${code}: cards=${localCards}`);
});

console.log(`\n=== ${TF} 样本：${files.length} 只，去重后建卡点 ${totalCards} 个（未定型 ${unconf}，${(100*unconf/totalCards).toFixed(1)}%）===`);
console.log('建卡级别分布:', JSON.stringify(levels));
console.log('\nhorizon(交易日) |  口径A 最近买点变  |  口径B 定点变  |  A变但B未变(噪音)');
HORIZONS.forEach(h => {
  const t = T[h];
  const p = x => (100 * x / t.n).toFixed(1) + '%';
  console.log(`${String(h).padStart(2)}d  (n=${t.n})  |  ${p(t.aChange).padStart(7)}  |  ${p(t.bChange).padStart(7)}  |  ${p(t.aOnly).padStart(7)}`);
});
console.log('\n口径B 按建卡时是否定型分层：');
HORIZONS.forEach(h => {
  const c = TC.c[h], u = TC.u[h];
  const pc = c.n ? (100 * c.bChange / c.n).toFixed(1) + '%' : '-';
  const pu = u.n ? (100 * u.bChange / u.n).toFixed(1) + '%' : '-';
  console.log(`${String(h).padStart(2)}d  定型(n=${String(c.n).padStart(4)}) ${pc.padStart(6)}   未定型(n=${String(u.n).padStart(4)}) ${pu.padStart(6)}`);
});
console.log('\n口径B 变化的方向（变松=危险 / 变紧=更保守 / 点没了）：');
HORIZONS.forEach(h => {
  const t = T[h];
  const f = k => (100 * TL[k][h] / t.n).toFixed(1) + '%';
  console.log(`${String(h).padStart(2)}d  变松 ${f('loose').padStart(6)}   变紧 ${f('tight').padStart(6)}   点没了 ${f('gone').padStart(6)}`);
});
console.log('\n发生变化的那些卡里，anchor 位移幅度分布（相对 a0）：');
HORIZONS.forEach(h => {
  const n = T[h].bChange || 1;
  const f = k => (100 * MAG[k][h] / n).toFixed(1) + '%';
  console.log(`${String(h).padStart(2)}d  <0.25% ${f('lt0.25').padStart(6)}   <0.5% ${f('lt0.5').padStart(6)}   <1% ${f('lt1').padStart(6)}   >=1% ${f('ge1').padStart(6)}`);
});
console.log('\n若加容差，口径B 的报错率会降到：');
HORIZONS.forEach(h => {
  const t = T[h];
  const f = x => (100 * x / t.n).toFixed(1) + '%';
  console.log(`${String(h).padStart(2)}d  无容差 ${f(t.bChange).padStart(6)}   容差0.5% ${f(MAG.lt1[h] + MAG.ge1[h]).padStart(6)}   容差1% ${f(MAG.ge1[h]).padStart(6)}`);
});
