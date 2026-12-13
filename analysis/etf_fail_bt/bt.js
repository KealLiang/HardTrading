/* ==========================================================================
 * bt.js —— ETF 缠论跟踪回测：失效位「严格执行 vs 冗余 x% vs 等30分买点」
 *
 * 口径（与 ChanLens app 一致，不得改）：
 *   - 日线定方向：日线最新「已确认」买卖点的方向 = 允许方向（出现反向点则翻转）
 *   - 30分定时机：CLScanner.pickSignal(ks,res,{maxLag:10}) + confirmed（分型右侧3根K）
 *   - 入场：信号确认次日开盘价
 *   - 失效位：CLScanner.anchorOf —— 一买=自身低点 / 二买=引用一买低点(extra.b1) /
 *             三买=中枢ZG；卖点对称
 *   - 盈利端（各组统一）：到最近完成笔前高(targetHigh/Low)减 1/3；剩余用动盈
 *     （refsFor trailLow/High，只上移），收盘跌破次日开盘清仓；日线方向翻转亦次日开盘清仓
 *   - 出场对照组：
 *       A        收盘破失效位 → 次日开盘离场
 *       B(x)     收盘超过失效位 x% 才离场
 *       C        破位后不马上走，等 30分同向买卖点确认再离场（动盈/翻转仍照走）
 *
 * 无未来函数：
 *   - t 日一切计算只用 t 及以前数据；执行一律 t+1 开盘
 *   - 目标减仓/动盈用「前一日收盘算出的参照」作用于「今日盘中」，当日新结构次日才生效
 *   - 逐日切片分析（每天重新 analyze），不用整段先算后回放
 * ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const Chan = require('D:/Trading/plugins/chanlens/core/chan.js');
const CLScanner = require('D:/Trading/plugins/chanlens/core/scanner.js').CLScanner;

/* ------------------------------------------------ 参数 */
const CODES = (process.env.BT_CODES ? process.env.BT_CODES.split(',') : ['512880', '512800', '512480', '513260', '159995', '159857',
               '512980', '159819', '515880', '513050', '562500', '159869',
               '515700', '159928', '159992', '512660', '159825', '512200',
               '515220', '159949', '510300', '159353', '512890', '159207',
               '518880', '511010']);
const DAILY_DIR = 'D:/Trading/data/etfs';
const M30_DIR = 'D:/Trading/data/etfs_bt_30m';
const OUT_DIR = 'D:/Trading/analysis/etf_fail_bt';
const DAILY_WIN = +(process.env.BT_DAILY_WIN || 800);       // 日线分析窗口（对齐 app 看图 800 根）
const M30_WIN = +(process.env.BT_M30_WIN || 4000);          // 30分分析窗口（约500个交易日）
const MAXLAG = +(process.env.BT_MAXLAG || 10);              // 信号新鲜度（30分 bar 数），同 app SCAN.maxLag
const DAILY_WARMUP = +(process.env.BT_DAILY_WARMUP || 150);
const M30_WARMUP = +(process.env.BT_M30_WARMUP || 300);
const V_WINDOW = 20;        // 离场后 N 个交易日创极端新高/新低 = 错过V反

const GROUPS = [
  { id: 'A',    kind: 'A' },
  { id: 'B0.5', kind: 'B', x: 0.5 },
  { id: 'B1',   kind: 'B', x: 1 },
  { id: 'B2',   kind: 'B', x: 2 },
  { id: 'B3',   kind: 'B', x: 3 },
  { id: 'C',    kind: 'C' }
];

/* ------------------------------------------------ 数据加载 */
function num(v) { const x = parseFloat(v); return isFinite(x) ? x : NaN; }

function loadCSV(file, cols) {
  const txt = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
  const lines = txt.split(/\r?\n/).filter(l => l.trim());
  const head = lines[0].split(',').map(s => s.trim());
  const idx = {};
  for (const key of Object.keys(cols)) {
    let i = head.indexOf(cols[key]);
    if (i < 0 && (key === 'd' || key === 'ts')) i = 0;   // 时间列兜底取第0列
    idx[key] = i;
  }
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',');
    const r = {};
    for (const key of Object.keys(cols)) r[key] = idx[key] >= 0 ? c[idx[key]] : c[0];
    const o = num(r.o), h = num(r.h), l = num(r.l), cl = num(r.c);
    if (!isFinite(o) || !isFinite(h) || !isFinite(l) || !isFinite(cl) || cl <= 0) continue;
    r.o = o; r.h = h; r.l = l; r.c = cl;
    if ('d' in idx) { r.d = String(r.d).slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(r.d)) continue; }
    if ('ts' in idx) r.ts = String(r.ts).trim();
    rows.push(r);
  }
  return rows;
}

function loadDaily(code) {
  const f = path.join(DAILY_DIR, code + '.csv');
  if (!fs.existsSync(f)) return null;
  const rows = loadCSV(f, { d: '日期', o: '开盘', c: '收盘', h: '最高', l: '最低' });
  const map = new Map();
  for (const r of rows) map.set(r.d, r);
  return [...map.values()].sort((a, b) => a.d < b.d ? -1 : 1);
}

function loadM30(code) {
  const f = path.join(M30_DIR, code + '.csv');
  if (!fs.existsSync(f)) return null;
  const rows = loadCSV(f, { d: '时间', ts: '时间', o: '开盘', c: '收盘', h: '最高', l: '最低' });
  rows.sort((a, b) => a.ts < b.ts ? -1 : 1);
  return rows;
}

/* ------------------------------------------------ 交易收尾 */
function realizePartial(s, day, price, w) {
  s.pos.legs.push({ day, price, w });
  s.pos.remaining -= w;
}

function closeTrade(s, exitDay, exitPrice, reason) {
  const pos = s.pos;
  s.pos = null; s.pendingExit = null;
  pos.legs.push({ day: exitDay, price: exitPrice, w: pos.remaining });
  let pnl = 0;
  for (const lg of pos.legs) pnl += lg.w * pos.dir * (lg.price / pos.entryPrice - 1);
  s.trades.push({
    dir: pos.dir, level: pos.sig.level, note: pos.sig.note,
    readyDay: pos.sig.readyDay, confirmDay: pos.confirmDay,
    entryDay: pos.entryDay, entryPrice: pos.entryPrice,
    failLevel: pos.failLevel, target: pos.targetInfo,
    exitDay, exitPrice, reason, pnl,
    maxHighDuring: pos.maxHigh, maxLowDuring: pos.maxLow
  });
}

/* ------------------------------------------------ 组状态机：一日一步 */
function step(G, s, snap) {
  /* 1) 昨日收盘的决定 → 今日开盘执行（无条件，保证 t+1 纪律） */
  if (s.pendingExit && s.pos) closeTrade(s, snap.date, snap.open, s.pendingExit);
  s.pendingExit = null;
  if (s.pendingEntry && !s.pos) {
    const pe = s.pendingEntry;
    s.pendingEntry = null;
    s.consumed.add(pe.id);
    s.pos = {
      dir: pe.type > 0 ? 1 : -1, entryPrice: snap.open, entryDay: snap.date,
      sig: pe, confirmDay: pe.seenDay, failLevel: pe.anchor, markKg: pe.markKg,
      remaining: 1, legs: [], targetTaken: false, targetInfo: null,
      broken: false, brokenDay: null, refs: null,
      maxHigh: snap.high, maxLow: snap.low
    };
  }

  const pos = s.pos;

  /* 2) 空仓：收盘找明日入场信号 */
  if (!pos) {
    if (snap.regime != null && snap.sig && snap.sig.confirmed &&
        snap.sig.type === snap.regime && !s.pendingEntry) {
      s.pendingEntry = snap.sig;               // sig 已带 id/anchor/markKg/readyDay/seenDay
      s.pendingEntry.seenDay = snap.date;      // 观察到确认的交易日
    }
    return;
  }

  /* 3) 持仓：记当日极值（V反统计用） */
  pos.maxHigh = Math.max(pos.maxHigh, snap.high);
  pos.maxLow = Math.min(pos.maxLow, snap.low);

  /* 4) 用「昨日收盘算出的参照」管今日盘中（严格无未来） */
  const r0 = pos.refs;
  if (r0) {
    if (pos.dir > 0) {
      if (!pos.targetTaken && r0.targetHigh != null && snap.high >= r0.targetHigh) {
        const fill = Math.min(r0.targetHigh, snap.open);
        pos.targetTaken = true; pos.targetInfo = { day: snap.date, price: fill };
        realizePartial(s, snap.date, fill, 1 / 3);
      }
      if (r0.trailLow != null && snap.close < r0.trailLow && !s.pendingExit) s.pendingExit = 'trail';
    } else {
      if (!pos.targetTaken && r0.targetLow != null && snap.low <= r0.targetLow) {
        const fill = Math.max(r0.targetLow, snap.open);
        pos.targetTaken = true; pos.targetInfo = { day: snap.date, price: fill };
        realizePartial(s, snap.date, fill, 1 / 3);
      }
      if (r0.trailHigh != null && snap.close > r0.trailHigh && !s.pendingExit) s.pendingExit = 'trail';
    }
  }

  /* 5) 失效位判定（收盘 vs 固定失效位） */
  const fl = pos.failLevel, c = snap.close;
  if (!s.pendingExit) {
    if (pos.dir > 0) {
      if (G.kind === 'A' && c < fl) s.pendingExit = 'fail';
      else if (G.kind === 'B' && c < fl * (1 - G.x / 100)) s.pendingExit = 'fail';
      else if (G.kind === 'C' && c < fl && !pos.broken) { pos.broken = true; pos.brokenDay = snap.date; }
    } else {
      if (G.kind === 'A' && c > fl) s.pendingExit = 'fail';
      else if (G.kind === 'B' && c > fl * (1 + G.x / 100)) s.pendingExit = 'fail';
      else if (G.kind === 'C' && c > fl && !pos.broken) { pos.broken = true; pos.brokenDay = snap.date; }
    }
  }

  /* 6) C 组：破位后等 30分同向买卖点（confirmed）出现 */
  if (G.kind === 'C' && pos.broken && !s.pendingExit) {
    for (const p of snap.confirmedPts) {
      if (p.type !== pos.dir) continue;
      if (p.readyDay > pos.brokenDay) { s.pendingExit = 'failC'; break; }
    }
  }

  /* 7) 日线方向翻转 → 次日开盘清仓（各组统一） */
  if (!s.pendingExit && snap.regime != null && snap.regime !== pos.dir) s.pendingExit = 'flip';

  /* 8) 收盘后推进动盈/目标参照（明日生效） */
  pos.refs = CLScanner.refsFor([{ c: snap.close }], { bis: snap.bis }, pos.dir, pos.entryPrice, pos.markKg);
}

/* ------------------------------------------------ 单只 ETF 回测 */
function runETF(code, daily, m30) {
  const m30End = new Map();                    // 日期 -> 该日最后一条30分的全局索引
  for (let i = 0; i < m30.length; i++) m30End.set(m30[i].d, i);

  const st = GROUPS.map(() => ({
    pos: null, pendingEntry: null, pendingExit: null,
    consumed: new Set(), trades: []
  }));
  let firstProcessed = null;

  const firstM30Date = m30[0].d;
  let di0 = daily.findIndex(r => r.d >= firstM30Date);
  if (di0 < 0) return null;

  for (let i = di0; i < daily.length; i++) {
    const d = daily[i].d;
    if (!m30End.has(d)) continue;
    const endG = m30End.get(d);
    if (endG < M30_WARMUP) continue;   // 日线有完整历史，只需等 30分 走出结构
    if (!firstProcessed) firstProcessed = d;

    /* —— 日线方向（窗口 800，最新已确认点）—— */
    const dStart = Math.max(0, i - DAILY_WIN + 1);
    const dks = daily.slice(dStart, i + 1).map(r => ({ t: r.d, o: r.o, h: r.h, l: r.l, c: r.c, v: 0 }));
    const dres = Chan.analyze(dks, {});
    let regime = null;
    for (const p of dres.points) {
      if (!p.confirmed) continue;
      if (!regime || p.readyK >= regime.readyK) regime = p;
    }

    /* —— 30分切片 —— */
    const wStart = Math.max(0, endG - M30_WIN + 1);
    const off = wStart;
    const wks = m30.slice(wStart, endG + 1).map(r => ({ t: r.ts, o: r.o, h: r.h, l: r.l, c: r.c, v: 0 }));
    const res30 = Chan.analyze(wks, {});

    const snap = {
      date: d, regime: regime ? regime.type : null,
      open: daily[i].o, high: daily[i].h, low: daily[i].l, close: daily[i].c,
      sig: null,
      confirmedPts: res30.points.filter(p => p.confirmed).map(p => ({
        type: p.type, readyDay: wks[p.readyK] ? wks[p.readyK].t.slice(0, 10) : ''
      })),
      bis: res30.bis.map(b => ({ dir: b.dir, startK: off + b.startK, high: b.high, low: b.low }))
    };

    /* pickSignal 选当前最佳信号（app 同款判据），定位底层点拿失效锚 */
    const sig = CLScanner.pickSignal(wks, res30, { maxLag: MAXLAG });
    if (sig && sig.confirmed) {
      const p = res30.points.find(q => q.readyK === sig.readyK && q.type === sig.type && q._k === sig.markK);
      if (p) {
        const anchor = CLScanner.anchorOf(p);
        if (anchor != null) {
          snap.sig = {
            id: [sig.level, sig.type, sig.t, sig.price].join('|'),
            level: sig.level, type: sig.type, note: sig.note, price: sig.price,
            confirmed: true,
            readyDay: wks[sig.readyK] ? wks[sig.readyK].t.slice(0, 10) : '',
            anchor, markKg: off + sig.markK
          };
        }
      }
    }

    for (let gi = 0; gi < GROUPS.length; gi++) step(GROUPS[gi], st[gi], snap);
  }

  const lastDay = daily[daily.length - 1];
  for (const s of st) if (s.pos) closeTrade(s, lastDay.d, lastDay.c, 'endOfData');

  return GROUPS.map((G, gi) => ({
    group: G.id,
    trades: st[gi].trades,
    firstDay: firstProcessed || daily[di0].d
  }));
}

/* ------------------------------------------------ 汇总统计 */
function calcMetrics(trades) {
  const n = trades.length;
  if (!n) return { n: 0 };
  const wins = trades.filter(t => t.pnl > 0);
  const losses = trades.filter(t => t.pnl <= 0);
  const avgWin = wins.length ? wins.reduce((a, t) => a + t.pnl, 0) / wins.length : 0;
  const avgLoss = losses.length ? Math.abs(losses.reduce((a, t) => a + t.pnl, 0) / losses.length) : 0;
  const exp = trades.reduce((a, t) => a + t.pnl, 0) / n;
  let eq = 1, peak = 1, mdd = 0;
  const sorted = trades.slice().sort((a, b) => a.entryDay < b.entryDay ? -1 : 1);
  for (const t of sorted) { eq *= (1 + t.pnl); if (eq > peak) peak = eq; mdd = Math.max(mdd, 1 - eq / peak); }
  const L = trades.filter(t => t.dir > 0), S = trades.filter(t => t.dir < 0);
  return {
    n, winRate: wins.length / n,
    pl: avgLoss > 0 ? avgWin / avgLoss : null,
    exp, mdd,
    nLong: L.length, nShort: S.length,
    expLong: L.length ? L.reduce((a, t) => a + t.pnl, 0) / L.length : null,
    expShort: S.length ? S.reduce((a, t) => a + t.pnl, 0) / S.length : null
  };
}

/* ------------------------------------------------ 主流程 */
(function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const all = {};
  const skipped = [];
  const t00 = Date.now();
  for (const code of CODES) {
    const t0 = Date.now();
    const daily = loadDaily(code);
    const m30 = loadM30(code);
    if (!daily || !m30 || daily.length < DAILY_WARMUP + 50 || m30.length < M30_WARMUP + 50) {
      skipped.push({ code, why: '数据不足', daily: daily ? daily.length : 0, m30: m30 ? m30.length : 0 });
      console.log(`[skip] ${code}`);
      continue;
    }
    const res = runETF(code, daily, m30);
    if (!res) { skipped.push({ code, why: '窗口为空' }); continue; }

    // V反统计：离场后 V_WINDOW 日内，多头创新高 / 空头创新低
    const dHigh = daily.map(r => r.h), dLow = daily.map(r => r.l);
    const dIdx = new Map(); daily.forEach((r, i) => dIdx.set(r.d, i));
    for (const g of res) {
      for (const t of g.trades) {
        const ei = dIdx.get(t.exitDay), bi = dIdx.get(t.entryDay);
        t.holdDays = (ei != null && bi != null) ? Math.max(1, ei - bi) : 1;
        t.missedV = false;
        if (ei != null && t.reason !== 'endOfData') {
          if (t.dir > 0) {
            let hiAfter = -Infinity;
            for (let j = ei + 1; j <= Math.min(ei + V_WINDOW, dHigh.length - 1); j++) hiAfter = Math.max(hiAfter, dHigh[j]);
            t.missedV = isFinite(hiAfter) && hiAfter > t.maxHighDuring;
          } else {
            let loAfter = Infinity;
            for (let j = ei + 1; j <= Math.min(ei + V_WINDOW, dLow.length - 1); j++) loAfter = Math.min(loAfter, dLow[j]);
            t.missedV = isFinite(loAfter) && loAfter < t.maxLowDuring;
          }
        }
      }
    }
    all[code] = { groups: res, dStart: res[0].firstDay, dEnd: daily[daily.length - 1].d };
    const total = res.reduce((a, g) => a + g.trades.length, 0);
    console.log(`[ok] ${code}  trades=${total}  ${((Date.now() - t0) / 1000).toFixed(1)}s  (${res[0].firstDay} ~ ${daily[daily.length - 1].d})`);
  }

  fs.writeFileSync(path.join(OUT_DIR, 'results.json'), JSON.stringify({ all, skipped }, null, 1));
  console.log(`ALL DONE in ${((Date.now() - t00) / 1000).toFixed(0)}s -> results.json`);
})();
