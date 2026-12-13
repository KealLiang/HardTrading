/* ==========================================================================
 * bt_intra.js —— 盘中口径重放：信号盘中首次显示的时刻入场
 *
 * 原理（由分型几何推出，近似）：
 *   信号挂靠 readyK=E（底分型中间 bar），分型右侧条件 = 右bar.high > E.high
 *   且 右bar.low > E.low。右bar=当根未收盘bar时，low 条件全天恒成立
 *   （日终 low > E.low ⇒ 盘中任意时刻亦然），故信号最早出现在
 *   「E+1 日盘中价格首次上穿 E.high」的那一刻。
 *
 * 执行假设：条件买单挂在 E.high，开盘高于该价则按开盘成交（跳空）。
 *   入场价 = 首根 high>=E.high 的 30m bar 的 max(open, E.high)。
 *   出场 = 入场日 + HOLD 个交易日后收盘（与 sim_annual HOLD 语义一致）。
 *
 * 对照（同一信号集、同一窗口）：
 *   A=旧口径（E+1 开盘）、B=次日口径（E+2 开盘）、C=盘中口径（本脚本）。
 *   基准 = 同窗口随机入场单笔。数据限制：仅 30m 覆盖期（2025-09 起）。
 * ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.js');
const Chan = require('D:/Trading/plugins/chanlens/core/chan.js');

const DIR_D = 'D:/Trading/data/etfs';
const DIR_30 = 'D:/Trading/data/etfs_bt_30m';
const FEE = 0.001, WARMUP = 500;
const HOLD = parseInt(process.env.HOLD || '10', 10);
const LEVEL = parseInt(process.env.LEVEL || '0', 10);
const log = m => process.stderr.write(m + '\n');

/* ---- 数据加载 ---- */
function loadDaily(code) {
  const ks = L.loadETF(path.join(DIR_D, code + '.csv')).ks;
  for (const k of ks) k.date = k.t;
  return ks;
}
function load30(code) {
  const txt = fs.readFileSync(path.join(DIR_30, code + '.csv'), 'utf8').replace(/^\uFEFF/, '');
  const lines = txt.split(/\r?\n/).filter(x => x.trim());
  const head = lines[0].split(',').map(s => s.trim());
  const ix = n => head.indexOf(n);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',');
    const t = String(c[ix('时间')] || '').trim();
    if (!/^\d{4}-\d{2}-\d{2}/.test(t)) continue;
    const o = +c[ix('开盘')], cl = +c[ix('收盘')], h = +c[ix('最高')], lo = +c[ix('最低')];
    rows.push({ date: t.slice(0, 10), o, c: cl, h, l: lo });
  }
  // 按日期分组，日内保持时序
  const byDate = new Map();
  for (const r of rows) { if (!byDate.has(r.date)) byDate.set(r.date, []); byDate.get(r.date).push(r); }
  return byDate;
}

/* ---- 日线信号扫描（与 sim_annual 同口径：首次发现） ---- */
function scanSignals(ks) {
  const seen = new Set(), sigs = [];
  for (let t = WARMUP; t < ks.length; t++) {
    const res = Chan.analyze(ks.slice(0, t + 1), {});
    for (const p of res.points) {
      if (p.type !== 1 || p.level < 1 || p.level > 3) continue;
      if (LEVEL && p.level !== LEVEL) continue;
      if (p.readyK > t) continue;
      const key = p.level + ':' + p.readyK;
      if (seen.has(key)) continue;
      seen.add(key);
      sigs.push({ level: p.level, readyK: p.readyK, discT: t });
    }
  }
  return sigs;
}

/* ---- 主流程 ---- */
const codes = fs.readdirSync(DIR_D).filter(f => f.endsWith('.csv')).map(f => f.replace('.csv', '')).sort();
const trades = { A: [], B: [], C: [] };        // 三口径单笔
let nSkip30 = 0, nSkipEnd = 0, nGapUp = 0, nTot = 0;
const premA = [];                               // C 相对 A 开盘的溢价
const covStart = {};                            // 每只 ETF 的 30m 覆盖起点（date）

for (const code of codes) {
  let ks, m30;
  try { ks = loadDaily(code); m30 = load30(code); } catch (e) { continue; }
  if (ks.length < WARMUP + HOLD + 60) continue;
  // 刻度一致性门禁：日线(前复权) vs 30m 若存在折算/拆分错配，整只剔除
  {
    const dailyC = new Map(ks.map(k => [k.t, k.c]));
    let checked = 0, mismatch = 0;
    for (const [d, bars] of m30) {
      const dc = dailyC.get(d);
      if (!(dc > 0)) continue;
      checked++;
      const r = bars[bars.length - 1].c / dc;
      if (r < 0.9 || r > 1.1) mismatch++;
    }
    if (checked < 50 || mismatch > 0) { log('skip ' + code + ' 刻度错配 ' + mismatch + '/' + checked); continue; }
  }
  const dates30 = [...m30.keys()].sort();
  if (!dates30.length) continue;
  covStart[code] = dates30[0];
  const sigs = scanSignals(ks);
  const last = ks.length - 1;

  for (const s of sigs) {
    const E = s.readyK, entryDay = E + 1;      // 信号盘中出现日 = readyK+1
    if (entryDay + HOLD > last) { nSkipEnd++; continue; }
    const dayDate = ks[entryDay].date;
    if (!covStart[code] || dayDate < covStart[code]) { nSkip30++; continue; }
    const bars = m30.get(dayDate);
    if (!bars || !bars.length) { nSkip30++; continue; }
    if (ks[entryDay].bad || ks[entryDay + HOLD].bad) { nSkip30++; continue; }
    const trigger = ks[E].h;
    if (!(trigger > 0)) { nSkip30++; continue; }
    nTot++;

    // C：盘中口径——首根 high>=trigger 的 30m bar
    let entry30 = null;
    for (const b of bars) { if (b.h >= trigger) { entry30 = b; break; } }
    if (!entry30) { nSkip30++; nTot--; continue; }
    const pC = Math.max(entry30.o, trigger);

    // A：旧口径（E+1 开盘）；B：次日口径（E+2 开盘）
    const pA = ks[entryDay].o;
    const pB = ks[entryDay + 1].o;
    if (pA > trigger) nGapUp++;

    const exitC = ks[entryDay + HOLD].c, exitB = ks[entryDay + 1 + HOLD].c;
    const rA = exitC / pA - 1 - FEE;
    const rB = exitB / pB - 1 - FEE;
    const rC = exitC / pC - 1 - FEE;
    if (isFinite(rA) && rA > -1) trades.A.push(rA);
    if (isFinite(rB) && rB > -1) trades.B.push(rB);
    if (isFinite(rC) && rC > -1) { trades.C.push(rC); premA.push(pC / pA - 1); }
  }
}

/* ---- 随机基准：同窗口（各 ETF 30m 覆盖期内）随机日入场 ---- */
function hashSeed(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
const rnd = [];
for (const code of codes) {
  let ks, m30;
  try { ks = loadDaily(code); m30 = load30(code); } catch (e) { continue; }
  if (ks.length < WARMUP + HOLD + 60) continue;
  const dates30 = [...m30.keys()].sort();
  if (!dates30.length) continue;
  const d0 = dates30[0];
  const idxs = [];
  for (let i = WARMUP; i < ks.length - HOLD - 1; i++) if (ks[i].date >= d0 && !ks[i].bad && !ks[i + HOLD].bad) idxs.push(i);
  if (!idxs.length) continue;
  const rng = L.makeRng(hashSeed(code) + HOLD);
  for (let k = 0; k < 600; k++) {
    const i = idxs[Math.floor(rng() * idxs.length)];
    const r = ks[i + HOLD].c / ks[i].o - 1 - FEE;
    if (isFinite(r) && r > -1) rnd.push(r);
  }
}

/* ---- 输出 ---- */
const pc = x => (100 * x).toFixed(2) + '%';
const pp = x => (x > 0 ? '+' : '') + (100 * x).toFixed(2) + 'pp';
console.log('=== 日线信号盘中口径重放（HOLD=' + HOLD + ' 日' + (LEVEL ? ' 纯' + LEVEL + '买' : '') + '，仅 30m 覆盖期 ' + (nTot + nSkip30) + ' 个信号中可用 ' + trades.C.length + '）===');
console.log('跳过：30m未覆盖 ' + nSkip30 + ' / 越界 ' + nSkipEnd + '；开盘已高于触发价(跳空)占比 ' + (nTot ? pc(nGapUp / nTot) : 'n/a'));
if (trades.C.length) console.log('盘中入场价相对当日开盘溢价：均值 ' + pc(L.mean(premA)) + '  中位 ' + pc(premA.slice().sort((a, b) => a - b)[Math.floor(premA.length / 2)]));
const rows = [['A 旧口径 E+1开盘', trades.A], ['B 次日口径 E+2开盘', trades.B], ['C 盘中口径 触发价', trades.C], ['R 随机基准(同窗口)', rnd]];
console.log('\n口径        | n    | 单笔均值 | 胜率   | vs随机        | Welch t');
console.log('-'.repeat(70));
const rMean = L.mean(rnd);
for (const [nm, arr] of rows) {
  if (!arr.length) { console.log(nm + ' | 无样本'); continue; }
  const m = L.mean(arr);
  const wins = arr.filter(r => r > 0).length / arr.length;
  const t = nm[0] === 'R' ? NaN : L.welchT(arr, rnd);
  console.log(nm.padEnd(12) + '| ' + String(arr.length).padStart(4) + ' | ' + pc(m).padStart(8) + ' | ' + pc(wins).padStart(6) + ' | ' + pp(m - rMean).padStart(9) + '      | ' + (isNaN(t) ? '  -' : L.f2(t)));
}
const tAB = L.welchT(trades.C, trades.B);
console.log('\nC(盘中) vs B(次日)：单笔差 ' + pp(L.mean(trades.C) - L.mean(trades.B)) + '，Welch t=' + L.f2(tAB));
console.log('C(盘中) vs A(旧口径)：单笔差 ' + pp(L.mean(trades.C) - L.mean(trades.A)));
