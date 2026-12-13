/* exits.js —— 三买出场原则对比
 *
 * 前提：入场点完全不改（三买确立次日开盘），只换「怎么走」。
 * 目的不是调参，是看哪一类出场原则更符合三买的赔率结构。
 *
 * 规则（每条都是"原则"的一种实现）：
 *   H    固定持有 N 日（基线）
 *   ZG   跌破中枢上沿就走，最长 60 日
 *   TP   涨到 +x% 就走（赚了就走），最长 60 日
 *   TR   移动止损：离入场后最高价回撤 k% 就走
 *   RR   达到 n 倍初始风险（1R = 入场到 ZG 的距离）就走
 *   MA   收盘跌破 MA5/MA10 就走
 *   NT   不出趋势就走：T 根内未涨过 y%，说明没起趋势，平掉
 *   ZT   ZG 止损 + 移动止损
 *
 * 输出：收益均值/中位/胜率/盈亏比/平均持有天数/日均收益/1R 倍数/超额
 */
'use strict';
const fs = require('fs');
const path = require('path');
const L = require('./lib.js');
const mean = L.mean, med = L.median, sd = L.sd;

const PP = x => x == null ? '—' : (x > 0 ? '+' : '−') + (100 * Math.abs(x)).toFixed(2) + 'pp';
const PCT = x => x == null ? '—' : (100 * x).toFixed(1) + '%';
const F2 = x => x == null ? '—' : x.toFixed(2);
const tS = a => a.length < 3 ? null : (sd(a) ? mean(a) / (sd(a) / Math.sqrt(a.length)) : null);

const STOCKS = !!process.env.STOCKS;
const PRE = STOCKS ? '_stock' : '';
const SRC = STOCKS ? L.DIR_S : L.DIR_E;
const MAXB = +(process.env.MAXB || 60);
const FEE = 0.001;

const file = path.join(__dirname, 'out', 'bt_b23' + PRE + '_x' + MAXB + '.json');
if (!fs.existsSync(file)) { console.error('缺 ' + file); process.exit(1); }
const J = JSON.parse(fs.readFileSync(file, 'utf8'));
const rows = J.rows.filter(z => z.lv === 3 && z.gap > 0 && z.zsZG > 0);

/* 按标的加载价格，建 date -> index */
const cache = {};
function px(code) {
  if (!cache[code]) {
    const ks = L.loadDaily(code, SRC);
    const m = new Map();
    ks.forEach((k, i) => m.set(k.date, i));
    cache[code] = { ks, m, o: ks.map(k => k.o), h: ks.map(k => k.h), l: ks.map(k => k.l), c: ks.map(k => k.c) };
  }
  return cache[code];
}

/* 统一模拟器：cb(i) 返回 null 表示继续，否则返回 {k, px, why} */
function sim(p, e, maxB, cb) {
  for (let i = e; i <= e + maxB; i++) {
    const r = cb(i);
    if (r) return r;
  }
  const k = e + maxB;
  return { k, px: p.o[k], why: 'time' };
}

function mkRet(o0, px) { return px / o0 - 1 - FEE; }

/* ============ 规则实现 ============ */
const RULES = {
  /* 固定持有 */
  H5: { lab: '固定持有 5 日', run: (p, e, ctx) => sim(p, e, Math.min(5, MAXB), () => null) },
  H10: { lab: '固定持有 10 日', run: (p, e, ctx) => sim(p, e, Math.min(10, MAXB), () => null) },
  H20: { lab: '固定持有 20 日', run: (p, e, ctx) => sim(p, e, Math.min(20, MAXB), () => null) },
  H60: { lab: '固定持有 60 日', run: (p, e, ctx) => sim(p, e, MAXB, () => null) },

  /* 结构止损 */
  ZG: {
    lab: '跌破 ZG 就走',
    run: (p, e, ctx) => sim(p, e, MAXB, i => {
      if (i > e && p.l[i] <= ctx.stop) return { k: i, px: Math.min(ctx.stop, p.o[i]), why: 'stop' };
      return null;
    })
  },
  /* 放宽止损：ZG 下方 N%（避免被中枢附近的噪音打掉） */
  ZG3: { lab: '跌破 ZG 再让 3%', run: (p, e, ctx) => stopAt(p, e, ctx.stop * 0.97) },
  ZG5: { lab: '跌破 ZG 再让 5%', run: (p, e, ctx) => stopAt(p, e, ctx.stop * 0.95) },
  ZG8: { lab: '跌破 ZG 再让 8%', run: (p, e, ctx) => stopAt(p, e, ctx.stop * 0.92) },
  /* 结构上真正走坏：跌破中枢下沿 ZD */
  ZD: { lab: '跌破 ZD 才走', run: (p, e, ctx) => stopAt(p, e, ctx.zd) },
  ZD5: { lab: '跌破 ZD 再让 5%', run: (p, e, ctx) => stopAt(p, e, ctx.zd * 0.95) },
  /* 组合：+8% 止盈 / 破 ZD-5% 止损 / 最长 60 日 */
  TP8Z: {
    lab: '止盈 +8% + 破 ZD-5%',
    run: (p, e, ctx) => {
      const o0 = p.o[e], tg = o0 * 1.08, st = ctx.zd * 0.95;
      return sim(p, e, MAXB, i => {
        if (i <= e) return null;
        if (p.h[i] >= tg) return { k: i, px: Math.max(tg, p.o[i]), why: 'tp' };
        if (p.l[i] <= st) return { k: i, px: Math.min(st, p.o[i]), why: 'stop' };
        return null;
      });
    }
  },

  /* 赚了就走 */
  TP3: { lab: '涨 +3% 就走', run: (p, e, ctx) => tpAt(p, e, 0.03) },
  TP5: { lab: '涨 +5% 就走', run: (p, e, ctx) => tpAt(p, e, 0.05) },
  TP8: { lab: '涨 +8% 就走', run: (p, e, ctx) => tpAt(p, e, 0.08) },
  TP12: { lab: '涨 +12% 就走', run: (p, e, ctx) => tpAt(p, e, 0.12) },

  /* 移动止损 */
  TR5: { lab: '回撤 5% 就走', run: (p, e) => trail(p, e, 0.05) },
  TR8: { lab: '回撤 8% 就走', run: (p, e) => trail(p, e, 0.08) },
  TR12: { lab: '回撤 12% 就走', run: (p, e) => trail(p, e, 0.12) },

  /* 赔率兑现 */
  RR1: { lab: '赚 1R 就走', run: (p, e, ctx) => rrAt(p, e, ctx.R, 1) },
  RR2: { lab: '赚 2R 就走', run: (p, e, ctx) => rrAt(p, e, ctx.R, 2) },
  RR3: { lab: '赚 3R 就走', run: (p, e, ctx) => rrAt(p, e, ctx.R, 3) },

  /* 均线 */
  MA5: { lab: '收盘破 MA5 就走', run: (p, e, ctx) => maExit(p, e, 5) },
  MA10: { lab: '收盘破 MA10 就走', run: (p, e, ctx) => maExit(p, e, 10) },

  /* 不出趋势就走 */
  NT5: { lab: '5 日不涨 3% 就走', run: (p, e) => noTrend(p, e, 5, 0.03) },
  NT10: { lab: '10 日不涨 5% 就走', run: (p, e) => noTrend(p, e, 10, 0.05) },

  /* 组合 */
  ZT: {
    lab: 'ZG 止损 + 回撤 8%',
    run: (p, e, ctx) => {
      let hi = p.h[e];
      return sim(p, e, MAXB, i => {
        if (p.h[i] > hi) hi = p.h[i];
        if (i > e && p.l[i] <= ctx.stop) return { k: i, px: Math.min(ctx.stop, p.o[i]), why: 'stop' };
        if (i > e && p.c[i] <= hi * 0.92) return { k: i, px: p.o[Math.min(i + 1, p.c.length - 1)], why: 'trail' };
        return null;
      });
    }
  }
};

function stopAt(p, e, stop) {
  return sim(p, e, MAXB, i => {
    if (i > e && p.l[i] <= stop) return { k: i, px: Math.min(stop, p.o[i]), why: 'stop' };
    return null;
  });
}
function tpAt(p, e, x) {  const o0 = p.o[e], tg = o0 * (1 + x);
  return sim(p, e, MAXB, i => {
    if (i > e && p.h[i] >= tg) return { k: i, px: Math.max(tg, p.o[i]), why: 'tp' };
    return null;
  });
}
function rrAt(p, e, R, n) {
  const o0 = p.o[e], tg = o0 * (1 + R * n);
  return sim(p, e, MAXB, i => {
    if (i > e && p.h[i] >= tg) return { k: i, px: Math.max(tg, p.o[i]), why: 'rr' };
    return null;
  });
}
function trail(p, e, k) {
  let hi = p.h[e];
  return sim(p, e, MAXB, i => {
    if (p.h[i] > hi) hi = p.h[i];
    if (i > e && p.c[i] <= hi * (1 - k)) {
      const nx = Math.min(i + 1, p.c.length - 1);
      return { k: i, px: p.o[nx], why: 'trail' };
    }
    return null;
  });
}
function maExit(p, e, W) {
  let sum = 0;
  for (let j = e - W + 1; j <= e; j++) sum += p.c[j];
  for (let i = e + 1; i <= e + MAXB; i++) {
    sum += p.c[i] - p.c[i - W];
    const ma = sum / W;
    if (p.c[i] < ma) return { k: i, px: p.o[Math.min(i + 1, p.c.length - 1)], why: 'ma' };
  }
  const k = e + MAXB;
  return { k, px: p.o[k], why: 'time' };
}
function noTrend(p, e, T, y) {
  const o0 = p.o[e], tg = o0 * (1 + y);
  let hi = p.h[e];
  for (let i = e + 1; i <= e + MAXB; i++) {
    if (p.h[i] > hi) hi = p.h[i];
    if (i === e + T && hi < tg) {
      const nx = Math.min(i + 1, p.c.length - 1);
      return { k: i, px: p.o[nx], why: 'notrend' };
    }
    if (i > e + T && p.c[i] <= hi * 0.88) {
      const nx = Math.min(i + 1, p.c.length - 1);
      return { k: i, px: p.o[nx], why: 'trail' };
    }
  }
  const k = e + MAXB;
  return { k, px: p.o[k], why: 'time' };
}

/* ============ 跑 ============ */
const results = {};
for (const key of Object.keys(RULES)) results[key] = [];

let used = 0;
for (const z of rows) {
  const p = px(z.code);
  const e = p.m.get(z.date);
  if (e == null || e + MAXB >= p.c.length) continue;
  const o0 = p.o[e];
  if (!(o0 > 0)) continue;
  const R = (o0 - z.zsZG) / o0;
  if (!(R > 0)) continue;
  const ctx = { stop: z.zsZG, zd: z.zsZD, R };
  if (!(z.zsZD > 0)) continue;
  used++;
  for (const key of Object.keys(RULES)) {
    const r = RULES[key].run(p, e, ctx);
    const ret = mkRet(o0, r.px);
    const bars = r.k - e;
    /* 对照：同样持仓天数、死拿到期（剔除"持有时间"本身的贡献） */
    const kd = Math.min(e + bars, p.c.length - 1);
    const rDead = mkRet(o0, p.o[kd]);
    /* 止损触发后：从出场点再持有 20 日（检验是不是砍在低点） */
    let afterStop = null;
    if (r.why === 'stop') {
      const k2 = Math.min(r.k + 20, p.c.length - 1);
      afterStop = p.o[k2] / r.px - 1;
    }
    results[key].push({
      ret, bars, why: r.why, R, gap: z.gap, exS: z.exS, rOrig: z.r, afterStop,
      dVsDead: ret - rDead, discT: z.discT, code: z.code, date: z.date
    });
  }
}

/* ============ 报告 ============ */
const lines = [];
const say = s => { lines.push(s); console.log(s); };
say('三买出场原则对比 · ' + (STOCKS ? '个股' : 'ETF') + ' · n=' + used + ' · 最长 ' + MAXB + ' 日');
say('');
say('规则'.padEnd(20) + '均值'.padStart(10) + '中位'.padStart(10) + '胜率'.padStart(8) + '盈亏比'.padStart(7) +
  '持有'.padStart(6) + '日均'.padStart(9) + 'R倍数'.padStart(8) + 'vs死拿'.padStart(10) + '  t(vs死拿)');

for (const key of Object.keys(RULES)) {
  const a = results[key];
  if (a.length < 50) continue;
  const r = a.map(x => x.ret);
  const w = r.filter(v => v > 0), l = r.filter(v => v <= 0);
  const bars = mean(a.map(x => x.bars));
  const Rm = mean(a.map(x => x.R));
  const dv = a.map(x => x.dVsDead);
  say(RULES[key].lab.padEnd(20) +
    PP(mean(r)).padStart(10) + PP(med(r)).padStart(10) +
    PCT(w.length / r.length).padStart(8) +
    F2((w.length && l.length) ? mean(w) / Math.abs(mean(l)) : null).padStart(7) +
    bars.toFixed(0).padStart(6) +
    PP(mean(r) / bars).padStart(9) +
    F2(mean(r) / Rm).padStart(8) +
    PP(mean(dv)).padStart(10) + ('(' + F2(tS(dv)) + ')').padStart(12));
}

/* 出场原因分布 */
say('');
say('出场原因分布（%）');
for (const key of Object.keys(RULES)) {
  const a = results[key];
  if (!a.length) continue;
  const c = {};
  for (const x of a) c[x.why] = (c[x.why] || 0) + 1;
  say(RULES[key].lab.padEnd(20) + Object.keys(c).map(k => k + ' ' + (100 * c[k] / a.length).toFixed(0) + '%').join('  '));
}

/* 分档：贴住 ZG vs 远离 */
say('');
say('按 gap 分档的出场价值（vs 同期死拿，pp / 笔数）');
say('规则'.padEnd(20) + '贴≤1%'.padStart(18) + '中1~5%'.padStart(18) + '远>5%'.padStart(18));
for (const key of Object.keys(RULES)) {
  const a = results[key];
  if (a.length < 50) continue;
  const seg = (lo, hi) => a.filter(x => x.gap >= lo && x.gap < hi).map(x => x.dVsDead);
  const f = (arr) => arr.length >= 30 ? PP(mean(arr)) + '/' + arr.length : '—';
  say(RULES[key].lab.padEnd(20) + f(seg(0, 0.01)).padStart(18) + f(seg(0.01, 0.05)).padStart(18) + f(seg(0.05, 99)).padStart(18));
}

/* 止损是否砍在低点 */
{
  const a = results.ZG.filter(x => x.why === 'stop' && x.afterStop != null);
  if (a.length >= 30) {
    const after = a.map(x => x.afterStop);
    say('');
    say('跌破 ZG 止损 ' + a.length + ' 笔（占 ' + PCT(a.length / results.ZG.length) + '）：止损后再持 20 日平均 ' +
      PP(mean(after)) + '，中位 ' + PP(med(after)) + '，上涨占 ' + PCT(after.filter(v => v > 0).length / after.length));
  }
}

say('');
fs.writeFileSync(path.join(__dirname, 'out', 'exits' + PRE + '.txt'), lines.join('\n'), 'utf8');
console.log('\n已写入 out/exits' + PRE + '.txt');
