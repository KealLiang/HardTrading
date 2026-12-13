/* ==========================================================================
 * probe.js —— 「追踪中到底能看到什么」实测
 *
 * 复刻 app 里等待卡的每一次检查（checkPendingUpgrade 的真实路径）：
 *   analyze(ks) → pickSignal(maxLag 10) → 有信号=SIG；没信号 → candidates() → CAND / NONE
 *
 * 输出：
 *   ① 三种状态各占多少根 bar（用户体感：NONE 就是「⏳ 等信号」）
 *   ② 候选片段的持续时间、转成信号的比例、破线比例（用户体感：琥珀态多常见）
 *   ③ 每只每月出现几次候选窗口
 * 用法： node probe.js [30|daily]
 * ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');

global.self = global;
const Chan = require('D:/Trading/plugins/chanlens/core/chan.js');
const Scan = (() => { require('D:/Trading/plugins/chanlens/core/scanner.js'); return global.CLScanner; })();

const TF = process.argv[2] || '30';
const MAX_LAG = 10;

function num(v) { const x = parseFloat(v); return isFinite(x) ? x : NaN; }
function loadCSV(file, cols) {
  const txt = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = txt.split(/\r?\n/).filter(l => l.trim());
  const head = lines[0].split(',').map(s => s.trim());
  const idx = {};
  for (const k of Object.keys(cols)) { let i = head.indexOf(cols[k]); if (i < 0 && k === 'ts') i = 0; idx[k] = i; }
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',');
    const o = num(c[idx.o]), h = num(c[idx.h]), l = num(c[idx.l]), cl = num(c[idx.c]);
    if (![o, h, l, cl].every(isFinite) || cl <= 0) continue;
    rows.push({ ts: String(c[idx.ts]).trim(), o, h, l, c: cl });
  }
  return rows;
}

let DIR, COLS, WIN, BARS_PER_DAY;
if (TF === '30') {
  DIR = 'D:/Trading/data/etfs_bt_30m_adj'; COLS = { ts: '时间', o: '开盘', h: '最高', l: '最低', c: '收盘' };
  WIN = +(process.env.WIN || 800); BARS_PER_DAY = 8;
} else {
  DIR = 'D:/Trading/data/etfs'; COLS = { ts: '日期', o: '开盘', h: '最高', l: '最低', c: '收盘' };
  WIN = +(process.env.WIN || 800); BARS_PER_DAY = 1;
}

const files = fs.readdirSync(DIR).filter(f => /^\d{6}\.csv$/.test(f)).sort();
const agg = {
  bars: 0, sig: 0, cand: 0, none: 0,
  candByLevel: { 2: 0, 3: 0 },
  ep: [],            // { code, len, outcome, lvl, retrMax }
  sigBars: 0
};
const perCode = [];

for (const f of files) {
  const code = f.replace('.csv', '');
  const rows = loadCSV(path.join(DIR, f), COLS);
  if (rows.length < WIN + 120) continue;
  const start = rows.length - Math.min(rows.length - WIN, 900);  // 最近 ~900 根
  let cur = null;      // 当前候选片段
  const eps = [];
  let nSig = 0, nCand = 0, nNone = 0;

  for (let i = Math.max(WIN, start); i < rows.length; i++) {
    const ks = rows.slice(i - WIN + 1, i + 1).map(r => ({ o: r.o, h: r.h, l: r.l, c: r.c }));
    let res;
    try { res = Chan.analyze(ks, {}); } catch (e) { continue; }
    const close = ks[ks.length - 1].c;
    const sig = Scan.pickSignal(ks, res, { maxLag: MAX_LAG });
    let cands = [];
    if (!sig) { try { cands = Scan.candidates(ks, res, {}); } catch (e) { cands = []; } }

    if (sig) {
      nSig++;
      if (cur) { cur.outcome = 'signal'; cur.endAt = i; eps.push(cur); cur = null; }
    } else if (cands.length) {
      nCand++;
      const two = cands.find(c => c.level === 2), three = cands.find(c => c.level === 3);
      if (two) agg.candByLevel[2]++;
      if (three) agg.candByLevel[3]++;
      const c0 = cands[0];
      if (!cur || cur.key !== c0.level + '|' + c0.invalid.toFixed(4)) {
        if (cur) { cur.outcome = cur.outcome || 'gone'; cur.endAt = i; eps.push(cur); }
        cur = { code, lvl: c0.level, key: c0.level + '|' + c0.invalid.toFixed(4),
                startAt: i, retrMax: c0.retr, invalid: c0.invalid, type: c0.type,
                gap0: Math.abs(close - c0.refs[0]) / close };
      } else {
        cur.retrMax = Math.max(cur.retrMax, c0.retr);
        cur.len = i - cur.startAt + 1;
      }
      if (cur.len == null) cur.len = 1;
    } else {
      nNone++;
      if (cur) {
        const c = rows[i].c;
        cur.outcome = (cur.type > 0 ? c < cur.invalid : c > cur.invalid) ? 'broke' : 'gone';
        cur.endAt = i; eps.push(cur); cur = null;
      }
    }
  }
  if (cur) { cur.outcome = 'open'; eps.push(cur); }

  const eSig = eps.filter(e => e.outcome === 'signal').length;
  const eBroke = eps.filter(e => e.outcome === 'broke').length;
  const eGone = eps.filter(e => e.outcome === 'gone').length;
  perCode.push({ code, bars: nSig + nCand + nNone, sig: nSig, cand: nCand, none: nNone,
                 eps: eps.length, eSig, eBroke, eGone,
                 days: Math.round((nSig + nCand + nNone) / BARS_PER_DAY) });
  agg.bars += nSig + nCand + nNone;
  agg.sig += nSig; agg.cand += nCand; agg.none += nNone;
  agg.sigBars += nSig;
  eps.forEach(e => { e.len = e.len || 1; agg.ep.push(e); });
}

const pct = (a, b) => b ? (a / b * 100).toFixed(1) + '%' : '—';
const totalDays = perCode.reduce((s, x) => s + x.days, 0);
const totalMonths = totalDays / 21;

console.log('=== ' + (TF === '30' ? '30 分钟（前复权）' : '日线（前复权）') + ' · ' +
            files.length + ' 只 ETF · 最近约 ' + Math.round(totalDays / files.length) + ' 个交易日 ===');
console.log('bar 状态占比：SIG（已出信号/作战卡）' + pct(agg.sig, agg.bars) +
            '  CAND（回抽中·琥珀）' + pct(agg.cand, agg.bars) +
            '  NONE（⏳ 等信号）' + pct(agg.none, agg.bars));
console.log('候选 bar 里：三类 ' + agg.candByLevel[3] + ' 根 / 二类 ' + agg.candByLevel[2] + ' 根');
const lens = agg.ep.map(e => e.len).sort((a, b) => a - b);
const med = lens.length ? lens[Math.floor(lens.length / 2)] : 0;
console.log('候选片段 ' + agg.ep.length + ' 个：中位持续 ' + med + ' 根；' +
            '转信号 ' + agg.ep.filter(e => e.outcome === 'signal').length + '（' +
            pct(agg.ep.filter(e => e.outcome === 'signal').length, agg.ep.length) + '）· ' +
            '破线 ' + pct(agg.ep.filter(e => e.outcome === 'broke').length, agg.ep.length) + ' · ' +
            '消散 ' + pct(agg.ep.filter(e => e.outcome === 'gone').length, agg.ep.length));
console.log('每只每月候选窗口：' + (agg.ep.length / totalMonths).toFixed(2) + ' 次；' +
            '每次中位 ' + med + ' 根（约 ' + (med / BARS_PER_DAY).toFixed(1) + ' 个交易日）');
const lv2 = agg.ep.filter(e => e.lvl === 2), lv3 = agg.ep.filter(e => e.lvl === 3);
console.log('  三类片段 ' + lv3.length + '：转信号 ' + pct(lv3.filter(e => e.outcome === 'signal').length, lv3.length) +
            ' ｜ 二类片段 ' + lv2.length + '：转信号 ' + pct(lv2.filter(e => e.outcome === 'signal').length, lv2.length));
const gaps = agg.ep.map(e => e.gap0).filter(v => v != null).sort((a, b) => a - b);
console.log('近档挂单价距当时现价 中位 ' + (gaps[Math.floor(gaps.length / 2)] * 100).toFixed(2) + '% · 90 分位 ' +
  (gaps[Math.floor(gaps.length * 0.9)] * 100).toFixed(2) + '%');
console.log('候选期间最大回撤幅度（相对笔终点）中位：' +
  (agg.ep.map(e => e.retrMax).sort((a, b) => a - b)[Math.floor(agg.ep.length / 2)] * 100).toFixed(2) + '%');

console.log('\n-- 每只明细（按候选窗口数排） --');
perCode.sort((a, b) => b.eps - a.eps).forEach(x => {
  console.log(x.code + '  ' + x.days + '日  SIG ' + pct(x.sig, x.bars) +
    '  CAND ' + pct(x.cand, x.bars) + '  NONE ' + pct(x.none, x.bars) +
    '  窗口 ' + x.eps + '（转信号 ' + x.eSig + '/破线 ' + x.eBroke + '/消散 ' + x.eGone + '）');
});

fs.writeFileSync(path.join(__dirname, 'probe_' + TF + '.json'),
  JSON.stringify({ agg: { bars: agg.bars, sig: agg.sig, cand: agg.cand, none: agg.none,
    ep: agg.ep.length }, perCode }, null, 1));
