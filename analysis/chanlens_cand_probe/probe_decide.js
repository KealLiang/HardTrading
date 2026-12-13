/* 决策口径审计：两件事
   A) 时间单上限 N 的分布 —— 若 N 常年大于实际持仓根数，这一层出场等于不存在
   B) 建卡时 buildPlan 用 stop 算条件单，而推进用 trail 算 —— 卡上数字会不会跳
   运行：node probe_decide.js [30|daily] */
'use strict';
const fs = require('fs'), path = require('path');
const P = 'D:/Trading/plugins/chanlens/core/';
const Chan = require(P + 'chan.js');
const S = require(P + 'scanner.js').CLScanner;
const T = require(P + 'track.js').CLTrack;
const IND = require(P + 'indicators.js');

const IS_DAILY = process.argv[2] === 'daily';
const DIR = IS_DAILY ? 'D:/Trading/data/etfs' : 'D:/Trading/data/etfs_bt_30m_adj';
const LIMIT = 800, STEP = IS_DAILY ? 5 : 40, FWD = IS_DAILY ? 25 : 50;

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

const ns = [], trailCards = [], diffs = [];
let cards = 0, reachN = 0, neverNear = 0;

const files = fs.readdirSync(DIR).filter(f => f.endsWith('.csv'));
files.forEach(f => {
  const ks = readCSV(f);
  if (ks.length < LIMIT + FWD + 10) return;
  for (let i = LIMIT - 1; i < ks.length - FWD - 1; i += STEP) {
    const w0 = ks.slice(i - LIMIT + 1, i + 1);
    const r0 = Chan.analyze(w0, {});
    const sig = S.pickSignal(w0, r0, { maxLag: 10 });
    if (!sig) continue;
    const atr0 = IND.atr(w0, 20);
    const dir = sig.type > 0 ? 1 : -1;
    const stop = dir > 0 ? sig.refs.stopBuy : sig.refs.stopSell;
    if (stop == null || !atr0) continue;

    const n = T.timerN(r0.zhongshus);
    if (n != null) ns.push(n);
    cards++;

    /* B：建卡时 if 已存在动盈（信号之后已有回调笔），buildPlan 仍按 stop 算 */
    const trail0 = dir > 0 ? sig.refs.trailLow : sig.refs.trailHigh;
    const plan = T.buildPlan(sig, dir, IS_DAILY ? 'daily' : '30m',
      { atr20: atr0, fmtPrice: v => String(v), fmtCond: T.fmt2 });
    if (trail0 != null && plan.condStop != null) {
      const byTrail = Math.round((trail0 + (dir > 0 ? -0.5 : 0.5) * atr0) * 100) / 100;
      trailCards.push(1);
      diffs.push(Math.abs(byTrail - plan.condStop));
    }

    /* A：这张卡后续 FWD 根里，bars 能不能走到 N。
       窗口内信号位 sig.markK，窗口末尾距它有 (LIMIT-1-markK) 根，再往前推 FWD 根 */
    if (n == null) continue;
    const maxBars = (LIMIT - 1 - sig.markK) + FWD;
    if (maxBars >= n) reachN++;
    else if (maxBars < n * 0.6) neverNear++;
  }
});

const q = (a, p) => { if (!a.length) return '-'; const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * s.length))]; };
console.log(`\n=== ${IS_DAILY ? '日线' : '30m'} · ${cards} 张卡 ===`);
console.log(`A) 时间单上限 N 分布：min=${q(ns, 0)}  p25=${q(ns, .25)}  p50=${q(ns, .5)}  p75=${q(ns, .75)}  p90=${q(ns, .9)}  max=${q(ns, .999)}`);
console.log(`   前推 ${FWD} 根内 bars 能摸到 N 的卡：${reachN} / ${cards}  (${(100 * reachN / cards).toFixed(1)}%)`);
console.log(`   连 N 的 60% 都没到：${neverNear} / ${cards}  (${(100 * neverNear / cards).toFixed(1)}%)`);
console.log(`B) 建卡时已有动盈的卡：${trailCards.length} / ${cards}`);
if (diffs.length) {
  const pct = diffs.map(d => d);
  console.log(`   两种口径算出的条件单价差：mean=${(pct.reduce((a, b) => a + b, 0) / pct.length).toFixed(3)}  max=${Math.max(...pct).toFixed(3)}`);
  console.log(`   差值 > 0.5×ATR 的占比：${(100 * diffs.length / trailCards.length).toFixed(0)}%`); 
  console.log(`   有偏差的卡占全部：${(100 * diffs.filter(d => d > 0).length / cards).toFixed(1)}%`);
}
