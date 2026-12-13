/* 动态推进审计：用真实 30m / 日线数据复现 advanceTrackState 每一步，
   对比「2.6.0 的实现」与「2.6.1 的修法」在三个副作用上的差别：
     ① 已触发的卡被 ATR 抖动复位 → 同一笔破位反复提醒
     ② timerN 随中枢重算漂移 → 上限自己变，甚至小于已持根数（假到期）
     ③ started 从 true 翻回 false / bars 倒退
   运行：node dyn_audit.js [30|daily]        （SCALE=n 可放大价格模拟高价股）
*/
'use strict';
const fs = require('fs'), path = require('path');
const P = 'D:/Trading/plugins/chanlens/core/';
const Chan = require(P + 'chan.js');
const S = require(P + 'scanner.js').CLScanner;
const T = require(P + 'track.js').CLTrack;

const IS_DAILY = process.argv[2] === 'daily';
const DIR = IS_DAILY ? 'D:/Trading/data/etfs' : 'D:/Trading/data/etfs_bt_30m_adj';
const LIMIT = 800, STEP = IS_DAILY ? 5 : 40, FWD = IS_DAILY ? 20 : 40;
const SCALE = +(process.env.SCALE || 1);

function readCSV(f) {
  const rows = fs.readFileSync(path.join(DIR, f), 'utf8').replace(/^\uFEFF/, '').trim().split(/\r?\n/);
  const out = [];
  for (let i = 1; i < rows.length; i++) {
    const a = rows[i].split(',');
    const k = { t: a[0], o: +a[1] * SCALE, c: +a[2] * SCALE, h: +a[3] * SCALE, l: +a[4] * SCALE };
    if (isFinite(k.c) && k.c > 0) out.push(k);
  }
  return out;
}
function atr(ks, n) {
  if (!ks || ks.length < n + 1) return null;
  let sum = 0;
  for (let i = ks.length - n; i < ks.length; i++) {
    const pc = ks[i - 1].c;
    sum += Math.max(ks[i].h - ks[i].l, Math.abs(ks[i].h - pc), Math.abs(ks[i].l - pc));
  }
  return sum / n;
}
const r2 = v => Math.round(v * 100) / 100;

function run(FIX) {
  const R = { cards: 0, triggered: 0, rearmed: 0, multiAlert: 0,
              nDrift: 0, nDrop: 0, nFalse: 0, startFlip: 0, barsBack: 0 };
  const files = fs.readdirSync(DIR).filter(f => f.endsWith('.csv'));
  files.forEach(f => {
    const ks = readCSV(f);
    if (ks.length < LIMIT + FWD + 10) return;
    for (let i = LIMIT - 1; i < ks.length - FWD - 1; i += STEP) {
      const w0 = ks.slice(i - LIMIT + 1, i + 1);
      const r0 = Chan.analyze(w0, {});
      const sig = S.pickSignal(w0, r0, { maxLag: 10 });
      if (!sig) continue;
      const rec = {
        dir: sig.type > 0 ? 1 : -1, entry: w0[w0.length - 1].c,
        stop: sig.type > 0 ? sig.refs.stopBuy : sig.refs.stopSell,
        trail: null, condStop: null, atr20: null,
        alertedStop: false, alertedTimer: false, bars: 0, started: false, timerN: null,
        markT: sig.t, markK: sig.markK
      };
      if (rec.stop == null) continue;
      R.cards++;

      let alerts = 0, localRearm = 0, everTriggered = false, prevStarted = false;
      for (let j = i; j < i + FWD; j++) {
        const w = ks.slice(j - LIMIT + 1, j + 1);
        const r = Chan.analyze(w, {});
        const mk = S.resolveMarkK(w, rec.markT, rec.markK);
        const rr = S.refsFor(w, r, rec.dir, rec.entry, mk);
        const trailNext = rec.dir > 0 ? rr.trailLow : rr.trailHigh;
        const trailMoved = trailNext != null &&
          (rec.trail == null || (rec.dir > 0 ? trailNext > rec.trail : trailNext < rec.trail));
        if (trailMoved) rec.trail = trailNext;

        const a = atr(w, 20);
        if (a) rec.atr20 = a;
        const base = rec.trail != null ? rec.trail : rec.stop;
        if (base != null && a > 0) {
          const next = r2(base + (rec.dir > 0 ? -0.5 : 0.5) * a);
          if (next !== rec.condStop) {
            const wasAlerted = rec.alertedStop;
            rec.condStop = next;
            if (!FIX) { rec.alertedStop = false; if (wasAlerted) localRearm++; }
            else if (trailMoved) rec.alertedStop = false;   // 只有动盈上移才重新允许提醒
          }
        }

        const barsRaw = w.length - 1 - mk;
        const prevBars = rec.bars;
        const bars = FIX ? Math.max(barsRaw, prevBars || 0) : barsRaw;
        if (FIX && barsRaw < prevBars) R.barsBack++;

        let started = false;
        if (rec.entry != null && a) {
          const thr = rec.dir > 0 ? rec.entry + 0.5 * a : rec.entry - 0.5 * a;
          for (let k = mk; k < w.length; k++) {
            const c = w[k].c;
            if (rec.dir > 0 ? c >= thr : c <= thr) { started = true; break; }
          }
        }
        const nNow = T.timerN(r.zhongshus);
        const prevN = rec.timerN;
        const useN = (FIX && prevN != null) ? prevN : nNow;
        if (useN != null && useN > 0) rec.timerN = useN;
        if (prevN != null && useN !== prevN) {
          R.nDrift++;
          if (useN < prevN) { R.nDrop++; if (rec.bars >= useN && prevN > rec.bars) R.nFalse++; }
        }
        rec.bars = bars;
        const st = FIX ? (rec.started || started) : started;
        rec.started = st;
        if (prevStarted && !st) R.startFlip++;
        prevStarted = st;

        const hit = T.check(rec, w[w.length - 1].c);
        if (hit.hit) {
          alerts++;
          if (hit.hit === 'cond') { rec.alertedStop = true; everTriggered = true; }
          else rec.alertedTimer = true;
        }
      }
      if (everTriggered) R.triggered++;
      if (localRearm >= 1) R.rearmed++;
      if (alerts > 1) R.multiAlert++;
    }
  });
  return R;
}

const A = run(false), B = run(true);
const pc = (x, y) => (y ? (100 * x / y).toFixed(1) + '%' : '-');
console.log(`\n=== ${IS_DAILY ? '日线' : '30m'} · ${A.cards} 张卡 · 前推 ${FWD} 根 · 价格×${SCALE} ===`);
console.log('指标                                        2.6.0(旧)      2.6.1(新)');
console.log(`破位触发过的卡                              ${String(A.triggered).padStart(10)}   ${String(B.triggered).padStart(10)}`);
console.log(`其中被 ATR 抖动复位（会重复提醒）            ${(A.rearmed + ' ' + pc(A.rearmed, A.triggered)).padStart(10)}   ${(B.rearmed + ' ' + pc(B.rearmed, B.triggered)).padStart(10)}`);
console.log(`同一张卡报 >1 次                             ${String(A.multiAlert).padStart(10)}   ${String(B.multiAlert).padStart(10)}`);
console.log(`timerN 漂移次数                              ${String(A.nDrift).padStart(10)}   ${String(B.nDrift).padStart(10)}`);
console.log(`其中「上限降到已持根数以下」的假到期          ${String(A.nFalse).padStart(10)}   ${String(B.nFalse).padStart(10)}`);
console.log(`started 由 true 翻回 false                   ${String(A.startFlip).padStart(10)}   ${String(B.startFlip).padStart(10)}`);
console.log(`bars 反而变小的次数                          ${String(A.barsBack).padStart(10)}   ${String(B.barsBack).padStart(10)}`);
