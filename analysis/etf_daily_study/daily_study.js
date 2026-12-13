/* ==========================================================================
 * daily_study.js —— 缠论信号价值 vs 出场结构 分离实验（日线全历史，只做多）
 *
 * 测量一（信号前瞻收益，只考"眼睛"）：
 *   每个已确认日线买点（一/二/三买），入场=确认次日开盘，
 *   统计其后 5/10/20 交易日收益，与全样本无条件基线对比。
 *   信号有价值 ⇔ 前瞻收益显著优于基线。不带任何出场规则。
 *
 * 测量二（完整策略，眼+手一起考）：
 *   同一信号流 + 完整出场结构（目标=前高减1/3、动盈只上移、失效位、翻转清仓），
 *   A 严格 / B0.5 冗余两组，费后（往返 0.1%）。
 *
 * 无未来函数：逐日切片 analyze（窗口 800，对齐 app），t 日计算只用 t 及以前，
 *   执行一律 t+1 开盘；目标/动盈用「昨日收盘算出的参照」管「今日盘中」。
 * ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const Chan = require('D:/Trading/plugins/chanlens/core/chan.js');
const CLScanner = require('D:/Trading/plugins/chanlens/core/scanner.js').CLScanner;

const CODES = (process.env.STUDY_CODES ? process.env.STUDY_CODES.split(',') : ['512880', '512800', '512480', '513260', '159995', '159857',
               '512980', '159819', '515880', '513050', '562500', '159869',
               '515700', '159928', '159992', '512660', '159825', '512200',
               '515220', '159949', '510300', '159353', '512890', '159207',
               '518880', '511010']);
const DAILY_DIR = 'D:/Trading/data/etfs';
const OUT_DIR = 'D:/Trading/analysis/etf_daily_study';
const WIN = +(process.env.STUDY_WIN || 800);     // 分析窗口，对齐 app
const MAXLAG = 10;
const FEE_RT = 0.001;                            // 往返费用 0.1%（万5×2）
const HORIZONS = [5, 10, 20];
const V_WINDOW = 20;
const GROUPS = [{ id: 'A', kind: 'A' }, { id: 'B0.5', kind: 'B', x: 0.5 }, { id: 'N', kind: 'A', noflip: true }];

/* ------------------------------------------------ 数据 */
function num(v) { const x = parseFloat(v); return isFinite(x) ? x : NaN; }
function loadDaily(code) {
  const f = path.join(DAILY_DIR, code + '.csv');
  if (!fs.existsSync(f)) return null;
  const txt = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
  const lines = txt.split(/\r?\n/).filter(l => l.trim());
  const head = lines[0].split(',').map(s => s.trim());
  const ix = n => head.indexOf(n);
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const c = lines[i].split(',');
    const o = num(c[ix('开盘')]), h = num(c[ix('最高')]), l = num(c[ix('最低')]), cl = num(c[ix('收盘')]);
    const d = String(c[ix('日期')] || c[0]).slice(0, 10);
    if (!isFinite(o) || !isFinite(h) || !isFinite(l) || !isFinite(cl) || cl <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(d)) continue;
    rows.push({ d, o, h, l, c: cl });
  }
  const map = new Map();
  for (const r of rows) map.set(r.d, r);
  return [...map.values()].sort((a, b) => a.d < b.d ? -1 : 1);
}

/* ------------------------------------------------ 前瞻收益 */
function fwdRets(daily, i) {                     // 自 open(i+1) 起
  const out = {};
  const o = daily[i + 1] ? daily[i + 1].o : null;
  if (o == null) return null;
  for (const N of HORIZONS) {
    const k = i + 1 + N;
    out[N] = (k < daily.length) ? daily[k].c / o - 1 : null;
  }
  return out;
}

/* ------------------------------------------------ 策略状态机（只做多） */
function closeTrade(s, exitDay, exitPrice, reason) {
  const pos = s.pos;
  s.pos = null; s.pendingExit = null;
  pos.legs.push({ day: exitDay, price: exitPrice, w: pos.remaining });
  let pnl = 0;
  for (const lg of pos.legs) pnl += lg.w * (lg.price / pos.entryPrice - 1);
  s.trades.push({
    code: s.code, level: pos.sig.level, note: pos.sig.note,
    readyDay: pos.sig.readyDay, confirmDay: pos.confirmDay,
    entryDay: pos.entryDay, entryPrice: pos.entryPrice,
    failLevel: pos.failLevel, exitDay, exitPrice, reason,
    pnl, pnlNet: pnl - FEE_RT, maxHigh: pos.maxHigh
  });
}
function step(G, s, snap) {
  if (s.pendingExit && s.pos) closeTrade(s, snap.date, snap.open, s.pendingExit);
  s.pendingExit = null;
  if (s.pendingEntry && !s.pos) {
    const pe = s.pendingEntry;
    s.pendingEntry = null;
    s.pos = {
      entryPrice: snap.open, entryDay: snap.date, sig: pe, confirmDay: pe.seenDay,
      failLevel: pe.anchor, markKg: pe.markKg, remaining: 1, legs: [],
      targetTaken: false, refs: null, maxHigh: snap.high
    };
  }
  const pos = s.pos;
  if (!pos) {
    if (snap.sig && snap.sig.confirmed && !s.pendingEntry && !s.consumed.has(snap.sig.id)) {
      s.pendingEntry = snap.sig;               // i 日收盘观察 → i+1 开盘执行
      snap.sig.seenDay = snap.date;
    }
    return;
  }
  pos.maxHigh = Math.max(pos.maxHigh, snap.high);
  const r0 = pos.refs;
  if (r0) {
    if (!pos.targetTaken && r0.targetHigh != null && snap.high >= r0.targetHigh) {
      const fill = Math.min(r0.targetHigh, snap.open);
      pos.targetTaken = true;
      pos.legs.push({ day: snap.date, price: fill, w: 1 / 3 });
      pos.remaining -= 1 / 3;
    }
    if (r0.trailLow != null && snap.close < r0.trailLow && !s.pendingExit) s.pendingExit = 'trail';
  }
  const fl = pos.failLevel, c = snap.close;
  if (!s.pendingExit) {
    if (G.kind === 'A' && c < fl) s.pendingExit = 'fail';
    else if (G.kind === 'B' && c < fl * (1 - G.x / 100)) s.pendingExit = 'fail';
  }
  if (!s.pendingExit && !G.noflip && snap.regime != null && snap.regime !== pos.dir) s.pendingExit = 'flip';
  pos.refs = CLScanner.refsFor([{ c: snap.close }], { bis: snap.bis }, 1, pos.entryPrice, pos.markKg);
}

/* ------------------------------------------------ 单只 */
function runCode(code, daily) {
  const st = GROUPS.map(G => ({ id: G.id, code, pos: null, pendingEntry: null, pendingExit: null, consumed: new Set(), trades: [] }));
  const signals = [];
  const baseSum = {}; for (const N of HORIZONS) baseSum[N] = { s: 0, n: 0, w: 0 };
  let firstDay = null;

  for (let i = WIN - 1; i < daily.length - 1; i++) {
    if (!firstDay) firstDay = daily[i + 1].d;

    // —— 基线：无条件前瞻收益 ——
    const fr = fwdRets(daily, i);
    if (fr) for (const N of HORIZONS) if (fr[N] != null) { baseSum[N].s += fr[N]; baseSum[N].n++; if (fr[N] > 0) baseSum[N].w++; }

    // —— 逐日切片分析 ——
    const ks = daily.slice(Math.max(0, i - WIN + 1), i + 1).map(r => ({ t: r.d, o: r.o, h: r.h, l: r.l, c: r.c, v: 0 }));
    const off = Math.max(0, i - WIN + 1);
    const res = Chan.analyze(ks, {});
    let regime = null;
    for (const p of res.points) if (p.confirmed && (!regime || p.readyK >= regime.readyK)) regime = p;

    // —— 信号（买点）——
    let snapSig = null;
    const sig = CLScanner.pickSignal(ks, res, { maxLag: MAXLAG });
    if (sig && sig.confirmed && sig.type > 0) {
      const p = res.points.find(q => q.readyK === sig.readyK && q.type === sig.type && q._k === sig.markK);
      if (p) {
        const anchor = CLScanner.anchorOf(p);
        if (anchor != null) {
          const id = [sig.level, sig.type, sig.t, sig.price].join('|');
          snapSig = {
            id, level: sig.level, type: sig.type, note: sig.note, price: sig.price,
            readyDay: ks[sig.readyK] ? ks[sig.readyK].t.slice(0, 10) : '',
            anchor, markKg: off + sig.markK, dir: 1, confirmed: true
          };
          // 测量一：新信号（未消费过）记前瞻收益
          const sid = code + '|' + id;
          if (!signals.some(x => x.id === sid)) {
            signals.push({ id: sid, code, note: sig.note, readyDay: snapSig.readyDay, regimeAgree: regime ? regime.type === sig.type : null, ...fr });
          }
        }
      }
    }

    // —— 测量二：策略状态机（snap=当日，与 bt.js 时序一致）——
    const snap = {
      date: daily[i].d, open: daily[i].o, high: daily[i].h, low: daily[i].l, close: daily[i].c,
      regime: regime ? regime.type : null, sig: null,
      bis: res.bis.map(b => ({ dir: b.dir, startK: off + b.startK, high: b.high, low: b.low }))
    };
    snap.sig = snapSig;
    for (let gi = 0; gi < GROUPS.length; gi++) step(GROUPS[gi], st[gi], snap);
  }
  const last = daily[daily.length - 1];
  for (const s of st) if (s.pos) closeTrade(s, last.d, last.c, 'endOfData');
  return { signals, baseSum, trades: st.map(s => ({ group: s.id, trades: s.trades })), firstDay, endDay: last.d };
}

/* ------------------------------------------------ 汇总 */
function mean(a) { return a.length ? a.reduce((x, y) => x + y, 0) / a.length : null; }
function metrics(trades, net) {
  const n = trades.length;
  if (!n) return { n: 0 };
  const pn = t => net ? t.pnlNet : t.pnl;
  const wins = trades.filter(t => pn(t) > 0);
  const losses = trades.filter(t => pn(t) <= 0);
  const avgWin = wins.length ? mean(wins.map(pn)) : 0;
  const avgLoss = losses.length ? Math.abs(mean(losses.map(pn))) : 0;
  let eq = 1, peak = 1, mdd = 0;
  for (const t of trades.slice().sort((a, b) => a.entryDay < b.entryDay ? -1 : 1)) { eq *= 1 + pn(t); if (eq > peak) peak = eq; mdd = Math.max(mdd, 1 - eq / peak); }
  return {
    n, win: wins.length / n, pl: avgLoss > 0 ? avgWin / avgLoss : null,
    exp: mean(trades.map(pn)), mdd,
    avgHold: (() => { const h = trades.map(t => t.holdDays).filter(x => x != null); return h.length ? mean(h) : null; })()
  };
}

(function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const all = {};
  const sigRows = [];
  const base = {}; for (const N of HORIZONS) base[N] = { s: 0, n: 0, w: 0 };
  const t00 = Date.now();
  for (const code of CODES) {
    const t0 = Date.now();
    const daily = loadDaily(code);
    if (!daily || daily.length < WIN + 60) { console.log(`[skip] ${code}`); continue; }
    const r = runCode(code, daily);
    for (const N of HORIZONS) { base[N].s += r.baseSum[N].s; base[N].n += r.baseSum[N].n; base[N].w += r.baseSum[N].w; }
    sigRows.push(...r.signals);
    // V反统计
    const dHigh = daily.map(x => x.h), dIdx = new Map(); daily.forEach((x, i) => dIdx.set(x.d, i));
    for (const g of r.trades) for (const t of g.trades) {
      const ei = dIdx.get(t.exitDay);
      t.holdDays = ei != null ? Math.max(1, ei - dIdx.get(t.entryDay)) : 1;
      t.missedV = false;
      if (ei != null && t.reason !== 'endOfData') {
        let hi = -Infinity;
        for (let j = ei + 1; j <= Math.min(ei + V_WINDOW, dHigh.length - 1); j++) hi = Math.max(hi, dHigh[j]);
        t.missedV = isFinite(hi) && hi > t.maxHigh;
      }
    }
    all[code] = { groups: r.trades, firstDay: r.firstDay, endDay: r.endDay, nSignals: r.signals.length };
    console.log(`[ok] ${code} sig=${r.signals.length} trades=${r.trades.reduce((a, g) => a + g.trades.length, 0)} ${((Date.now() - t0) / 1000).toFixed(0)}s (${r.firstDay}~${r.endDay})`);
  }

  /* —— 测量一汇总：按信号类型 —— */
  const byNote = {};
  for (const s of sigRows) { byNote[s.note] = byNote[s.note] || []; byNote[s.note].push(s); }
  const study = {};
  for (const [note, rows] of Object.entries(byNote)) {
    study[note] = {};
    for (const N of HORIZONS) {
      const v = rows.map(s => s[N]).filter(x => x != null);
      const b = base[N];
      study[note][N] = {
        n: v.length, exp: mean(v), win: v.filter(x => x > 0).length / v.length,
        baseExp: b.n ? b.s / b.n : null, baseWin: b.n ? b.w / b.n : null,
        edge: b.n ? mean(v) - b.s / b.n : null
      };
    }
  }
  const baseline = {};
  for (const N of HORIZONS) baseline[N] = { exp: base[N].n ? base[N].s / base[N].n : null, win: base[N].n ? base[N].w / base[N].n : null, n: base[N].n };

  /* —— 测量二汇总 —— */
  const strat = {};
  for (const g of GROUPS) {
    const allT = [];
    for (const code of Object.keys(all)) allT.push(...all[code].groups.find(x => x.group === g.id).trades);
    strat[g.id] = { gross: metrics(allT, false), net: metrics(allT, true) };
    const mdds = Object.keys(all).map(code => metrics(all[code].groups.find(x => x.group === g.id).trades, true).mdd).filter(x => x != null);
    strat[g.id].mddEtfAvg = mdds.length ? mean(mdds) : null;
    strat[g.id].reasons = {};
    for (const t of allT) strat[g.id].reasons[t.reason] = (strat[g.id].reasons[t.reason] || 0) + 1;
    strat[g.id].missedV = allT.filter(t => t.missedV).length;
  }

  const out = { codes: all, study, baseline, strat, sigRows };
  fs.writeFileSync(path.join(OUT_DIR, 'results.json'), JSON.stringify(out, null, 1));
  console.log(`\n== 基线（全样本无条件 ${HORIZONS.join('/')} 日前瞻收益）==`);
  for (const N of HORIZONS) console.log(`${N}d: exp=${(100 * baseline[N].exp).toFixed(2)}% win=${(100 * baseline[N].win).toFixed(0)}% n=${baseline[N].n}`);
  console.log('== 信号前瞻收益（相对基线 edge，百分点）==');
  for (const [note, s] of Object.entries(study))
    console.log(note.padEnd(14), HORIZONS.map(N => `${N}d n=${String(s[N].n).padStart(3)} edge=${(100 * s[N].edge).toFixed(2)}pp win=${(100 * s[N].win).toFixed(0)}%`).join(' | '));
  console.log('== 策略（日线全历史 只做多）==');
  for (const [g, v] of Object.entries(strat))
    console.log(g.padEnd(5), `n=${v.net.n}`, `expNet=${(100 * v.net.exp).toFixed(2)}%`, `expGross=${(100 * v.gross.exp).toFixed(2)}%`, `win=${(100 * v.net.win).toFixed(0)}%`, `pl=${v.net.pl ? v.net.pl.toFixed(2) : '-'}`, `mddETF均=${v.mddEtfAvg != null ? (100 * v.mddEtfAvg).toFixed(1) + '%' : '-'}`, `missedV=${v.missedV}`, JSON.stringify(v.reasons));
  console.log(`ALL DONE in ${((Date.now() - t00) / 1000).toFixed(0)}s`);
})();
