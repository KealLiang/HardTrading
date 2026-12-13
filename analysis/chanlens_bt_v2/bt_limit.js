/* ==========================================================================
 * bt_limit.js —— 挂单口径回测：「信号确认后不追价，挂有利价格等回踩」
 *
 * 用户假设：结构有方向 ⇒ 挂低价单，成交不了拉倒，不存在比随机差的问题。
 *
 * 机制：
 *   信号 K = readyK = E（底分型中间 bar）。
 *   信号最早在 E+1 盘中显示（上穿 E.high 时），故挂单从 E+2 起生效
 *   （实盘：E+1 看到信号，收盘后/次日挂单）。
 *   挂单价锚定信号 K 结构：
 *     LOW  = E.low            （回踩信号K低点）
 *     DEEP = E.low * 0.99     （低点下方 1%）
 *     SHALLOW = E.close       （信号K收盘价）
 *   订单有效期 WAIT 个交易日（默认 5）；有效期内任一日 low <= 挂单价即成交：
 *     成交价 = min(挂单价, 当日开盘)（跳空低开按更优的开盘成交）。
 *   成交后持有 HOLD 个交易日收盘卖出，费 0.1%，T+1 天然满足。
 *
 * 随机基准：完全相同的机制与几何——随机挑一根 K 当"伪信号K"，
 *   挂单价 = 该K的 low / low*0.99 / close，E+2 起生效，同 WAIT/HOLD。
 *   ⇒ 基准自带同样的"成交自选择"（只有跌到价的才成交），公平对比。
 * ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.js');
const Chan = require('D:/Trading/plugins/chanlens/core/chan.js');

const DIR_D = 'D:/Trading/data/etfs';
const FEE = 0.001, WARMUP = 500;
const HOLD = parseInt(process.env.HOLD || '10', 10);
const WAIT = parseInt(process.env.WAIT || '5', 10);
const NSEED = 20, DRAWS = 100;   // 随机基准：20种子 × 每ETF每种子100次
const log = m => process.stderr.write(m + '\n');

/* ---- 信号扫描（与 sim_annual/bt_intra 同口径：逐日切片首次发现） ---- */
function scanSignals(ks) {
  const seen = new Set(), sigs = [];
  for (let t = WARMUP; t < ks.length; t++) {
    const res = Chan.analyze(ks.slice(0, t + 1), {});
    for (const p of res.points) {
      if (p.type !== 1 || p.level < 1 || p.level > 3) continue;
      if (p.readyK > t) continue;
      const key = p.level + ':' + p.readyK;
      if (seen.has(key)) continue;
      seen.add(key);
      sigs.push({ level: p.level, readyK: p.readyK });
    }
  }
  return sigs;
}

/* ---- 挂单成交模拟：返回 { filled, fillDay, fillPrice } 或 null(越界) ---- */
function tryLimit(ks, anchorIdx, limitPx, startOffset, wait, hold) {
  const last = ks.length - 1;
  if (anchorIdx + startOffset + hold > last) return null;
  if (!(limitPx > 0)) return null;
  for (let d = anchorIdx + startOffset; d <= anchorIdx + startOffset + wait; d++) {
    if (d + hold > last) break;
    const k = ks[d];
    if (k.bad) continue;
    if (k.l <= limitPx) {
      const fp = Math.min(limitPx, k.o);          // 跳空低开按开盘（更优价）成交
      const x = ks[d + hold];
      if (x.bad) return null;
      return { fillDay: d, fillPrice: fp };
    }
  }
  return { filled: false };
}

/* ---- 主流程：信号 ---- */
const codes = fs.readdirSync(DIR_D).filter(f => f.endsWith('.csv')).map(f => f.replace('.csv', '')).sort();
const VARIANTS = ['LOW', 'DEEP', 'SHALLOW'];
const sigTrades = {}, sigN = {}, sigFilledN = {};
for (const v of VARIANTS) { sigTrades[v] = []; sigN[v] = 0; sigFilledN[v] = 0; }
let nSkipEnd = 0;

for (const code of codes) {
  let ks;
  try { ks = L.loadETF(path.join(DIR_D, code + '.csv')).ks; } catch (e) { continue; }
  if (ks.length < WARMUP + WAIT + HOLD + 60) continue;
  const sigs = scanSignals(ks);
  for (const s of sigs) {
    const E = s.readyK;
    if (!(ks[E].l > 0) || ks[E].bad) continue;
    const pxs = { LOW: ks[E].l, DEEP: ks[E].l * 0.99, SHALLOW: ks[E].c };
    for (const v of VARIANTS) {
      const m = tryLimit(ks, E, pxs[v], 2, WAIT, HOLD);   // E+2 起生效
      if (m === null) { nSkipEnd++; break; }               // 越界：只数一次
      sigN[v]++;
      if (m.filled === false) continue;                    // 未成交：无损失，也无样本
      const r = ks[m.fillDay + HOLD].c / m.fillPrice - 1 - FEE;
      if (isFinite(r) && r > -1) { sigTrades[v].push(r); sigFilledN[v]++; }
    }
  }
}

/* ---- 随机基准：同机制、同几何、同成交自选择 ---- */
function hashSeed(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
const rndTrades = {}, rndN = {};
for (const v of VARIANTS) { rndTrades[v] = []; rndN[v] = 0; }
for (const code of codes) {
  let ks;
  try { ks = L.loadETF(path.join(DIR_D, code + '.csv')).ks; } catch (e) { continue; }
  if (ks.length < WARMUP + WAIT + HOLD + 60) continue;
  const idxs = [];
  for (let i = WARMUP; i < ks.length; i++) if (!ks[i].bad && ks[i].l > 0) idxs.push(i);
  if (!idxs.length) continue;
  for (let seed = 0; seed < NSEED; seed++) {
    const rng = L.makeRng(hashSeed(code) + seed * 7919 + HOLD * 31 + WAIT);
    for (let k = 0; k < DRAWS; k++) {
      const R = idxs[Math.floor(rng() * idxs.length)];
      if (R + 2 + WAIT + HOLD > ks.length - 1) continue;
      const pxs = { LOW: ks[R].l, DEEP: ks[R].l * 0.99, SHALLOW: ks[R].c };
      for (const v of VARIANTS) {
        const m = tryLimit(ks, R, pxs[v], 2, WAIT, HOLD);
        if (m === null || m.filled === false) continue;
        const r = ks[m.fillDay + HOLD].c / m.fillPrice - 1 - FEE;
        if (isFinite(r) && r > -1) { rndTrades[v].push(r); rndN[v]++; }
      }
    }
  }
}

/* ---- 输出 ---- */
const pc = x => (100 * x).toFixed(2) + '%';
const pp = x => (x > 0 ? '+' : '') + (100 * x).toFixed(2) + 'pp';
console.log('=== 挂单口径：信号确认后挂单等回踩（WAIT=' + WAIT + ' HOLD=' + HOLD + ' 日，全历史，费0.1%）===');
console.log('变体       | 信号数 | 成交数 | 成交率 | 单笔均值 | 胜率   | 随机成交数 | 随机均值 | 超额      | Welch t');
console.log('-'.repeat(100));
for (const v of VARIANTS) {
  const st = sigTrades[v], rt = rndTrades[v];
  const m = L.mean(st), rm = L.mean(rt);
  const wins = st.filter(r => r > 0).length / st.length;
  const t = L.welchT(st, rt);
  console.log(v.padEnd(10) + '| ' + String(sigN[v]).padStart(6) + ' | ' + String(sigFilledN[v]).padStart(6) + ' | ' +
    pc(sigFilledN[v] / sigN[v]).padStart(6) + ' | ' + pc(m).padStart(8) + ' | ' + pc(wins).padStart(6) + ' | ' +
    String(rndN[v]).padStart(10) + ' | ' + pc(rm).padStart(8) + ' | ' + pp(m - rm).padStart(9) + ' | ' + L.f2(t));
}
console.log('\n未成交信号无成本无收益（成交不了拉倒），但机会成本 = 未成交率。');
