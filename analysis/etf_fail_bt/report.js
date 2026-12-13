/* ==========================================================================
 * report.js —— 读取 results.json 生成回测报告 report.html
 * 运行： node report.js
 * ========================================================================== */
'use strict';
const fs = require('fs');
const path = require('path');
const OUT_DIR = 'D:/Trading/analysis/etf_fail_bt';

const GROUP_IDS = ['A', 'B0.5', 'B1', 'B2', 'B3', 'C'];
const GROUP_DESC = {
  A: '严格：收盘破失效位，次日开盘离场',
  'B0.5': '冗余：收盘超过失效位 0.5% 才离场',
  B1: '冗余：收盘超过失效位 1% 才离场',
  B2: '冗余：收盘超过失效位 2% 才离场',
  B3: '冗余：收盘超过失效位 3% 才离场',
  C: '参考：破位后等 30分同向买点确认再离场'
};

const { all, skipped } = JSON.parse(fs.readFileSync(path.join(OUT_DIR, 'results.json'), 'utf8'));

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
    expShort: S.length ? S.reduce((a, t) => a + t.pnl, 0) / S.length : null,
    missedV: trades.filter(t => t.missedV).length
  };
}

/* —— 汇总 —— */
const pooled = {};   // group -> trades
for (const g of GROUP_IDS) pooled[g] = [];
for (const code of Object.keys(all)) {
  for (const gg of all[code].groups) if (pooled[gg.group]) pooled[gg.group].push(...gg.trades);
}
const pooledM = {};
for (const g of GROUP_IDS) pooledM[g] = calcMetrics(pooled[g]);

/* 合并表的 MDD 用「每只 ETF 自身权益曲线 MDD 的均值」——
   26 只交易串成一条曲线的 MDD 没有组合意义 */
(function fixPooledMdd() {
  const perEtf = {};
  for (const g of GROUP_IDS) perEtf[g] = [];
  for (const code of Object.keys(all)) {
    for (const gg of all[code].groups) {
      const m = calcMetrics(gg.trades);
      if (m.n) perEtf[gg.group].push(m.mdd);
    }
  }
  for (const g of GROUP_IDS) {
    const a = perEtf[g];
    pooledM[g].mdd = a.length ? a.reduce((x, y) => x + y, 0) / a.length : null;
  }
})();

/* —— HTML —— */
const fmtPct = v => v == null ? '—' : (v * 100).toFixed(2) + '%';
const fmtX = v => v == null ? '—' : v.toFixed(2);

function summaryTable(m) {
  const rows = GROUP_IDS.map(g => {
    const x = m[g];
    if (!x.n) return `<tr><td><b>${g}</b></td><td>0</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td></tr>`;
    return `<tr><td><b>${g}</b></td>
      <td>${x.n}</td>
      <td>${fmtPct(x.winRate)}</td>
      <td>${fmtX(x.pl)}</td>
      <td class="${x.exp >= 0 ? 'pos' : 'neg'}">${fmtPct(x.exp)}</td>
      <td>${fmtPct(x.mdd)}</td>
      <td>${x.missedV}</td>
      <td>${x.nLong} / ${x.expLong == null ? '—' : fmtPct(x.expLong)} &nbsp;|&nbsp; ${x.nShort} / ${x.expShort == null ? '—' : fmtPct(x.expShort)}</td></tr>`;
  });
  return `<table><thead><tr><th>组</th><th>次数</th><th>胜率</th><th>盈亏比</th><th>期望/次</th><th>最大回撤</th><th>错过V反</th><th>多头n/期望 | 空头n/期望</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function deltaTable(m) {
  const a = m.A;
  if (!a.n) return '<p>A 组无交易，无法对比。</p>';
  const rows = GROUP_IDS.filter(g => g !== 'A').map(g => {
    const x = m[g];
    if (!x.n) return `<tr><td><b>${g}</b></td><td>—</td><td>—</td><td>—</td><td>—</td></tr>`;
    const dExp = x.exp - a.exp, dWin = x.winRate - a.winRate, dMdd = x.mdd - a.mdd, dV = x.missedV - a.missedV;
    return `<tr><td><b>${g}</b></td>
      <td class="${dExp >= 0 ? 'pos' : 'neg'}">${(dExp * 100 >= 0 ? '+' : '') + (dExp * 100).toFixed(2)}pp</td>
      <td>${(dWin * 100 >= 0 ? '+' : '') + (dWin * 100).toFixed(1)}pp</td>
      <td class="${dMdd <= 0 ? 'pos' : 'neg'}">${(dMdd * 100 >= 0 ? '+' : '') + (dMdd * 100).toFixed(2)}pp</td>
      <td>${dV >= 0 ? '+' : ''}${dV}</td></tr>`;
  });
  return `<table><thead><tr><th>组 vs A</th><th>Δ期望/次</th><th>Δ胜率</th><th>Δ最大回撤</th><th>Δ错过V反</th></tr></thead><tbody>${rows.join('')}</tbody></table>`;
}

function etfSection(code, e) {
  const trades = {};
  for (const gg of e.groups) trades[gg.group] = gg.trades;
  const m = {};
  for (const g of GROUP_IDS) m[g] = calcMetrics(trades[g] || []);
  const totalN = GROUP_IDS.reduce((a, g) => a + m[g].n, 0);
  if (!totalN) return '';

  const rows = GROUP_IDS.map(g => {
    const x = m[g];
    if (!x.n) return `<tr><td><b>${g}</b></td><td>0</td><td>—</td><td>—</td><td>—</td><td>—</td><td>—</td></tr>`;
    return `<tr><td><b>${g}</b></td><td>${x.n}</td><td>${fmtPct(x.winRate)}</td><td>${fmtX(x.pl)}</td>
      <td class="${x.exp >= 0 ? 'pos' : 'neg'}">${fmtPct(x.exp)}</td><td>${fmtPct(x.mdd)}</td><td>${x.missedV}</td></tr>`;
  }).join('');

  const tradeRows = [];
  for (const g of GROUP_IDS) {
    for (const t of (trades[g] || [])) {
      tradeRows.push(`<tr class="${t.pnl >= 0 ? 'rowpos' : 'rowneg'}">
        <td>${g}</td>
        <td>${t.dir > 0 ? '多' : '空'}</td>
        <td>${t.level}类</td>
        <td>${t.note || ''}</td>
        <td>${t.readyDay}</td>
        <td>${t.confirmDay}</td>
        <td>${t.entryDay}</td>
        <td>${t.entryPrice.toFixed(3)}</td>
        <td>${t.failLevel.toFixed(3)}</td>
        <td>${t.target ? t.target.day + '@' + t.target.price.toFixed(3) : '—'}</td>
        <td>${t.exitDay}</td>
        <td>${t.exitPrice.toFixed(3)}</td>
        <td>${t.reason}</td>
        <td class="${t.pnl >= 0 ? 'pos' : 'neg'}">${(t.pnl * 100).toFixed(2)}%</td>
        <td>${t.holdDays}</td>
        <td>${t.missedV ? '⚠️' : ''}</td></tr>`);
    }
  }

  return `<section><h2>${code} <small>(${e.dStart} ~ ${e.dEnd})</small></h2>
    <table><thead><tr><th>组</th><th>次数</th><th>胜率</th><th>盈亏比</th><th>期望/次</th><th>最大回撤</th><th>错过V反</th></tr></thead><tbody>${rows}</tbody></table>
    <details><summary>交易明细（${tradeRows.length} 笔 × 全组，含确认日/入场/离场追溯）</summary>
    <table class="trades"><thead><tr><th>组</th><th>方向</th><th>级别</th><th>信号</th><th>信号ready日</th><th>确认日</th><th>入场日</th><th>入场价</th><th>失效位</th><th>目标减1/3</th><th>离场日</th><th>离场价</th><th>离场原因</th><th>盈亏</th><th>持仓交易日</th><th>错过V反</th></tr></thead>
    <tbody>${tradeRows.join('')}</tbody></table></details></section>`;
}

const reasonCnt = {};
for (const g of GROUP_IDS) {
  reasonCnt[g] = {};
  for (const t of pooled[g]) reasonCnt[g][t.reason] = (reasonCnt[g][t.reason] || 0) + 1;
}
const reasonRows = GROUP_IDS.map(g => `<tr><td><b>${g}</b></td>${
  ['fail', 'trail', 'flip', 'failC', 'endOfData'].map(r => `<td>${reasonCnt[g][r] || 0}</td>`).join('')
}</tr>`).join('');

const etfSections = Object.keys(all).map(c => etfSection(c, all[c])).join('\n');

const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>ETF 缠论失效位回测：严格 vs 冗余</title>
<style>
  body{font-family:-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;background:#fafafa;color:#1a1a1a;margin:0;padding:16px;max-width:1080px;margin:0 auto;font-size:14px;}
  h1{font-size:20px;} h2{font-size:16px;margin-top:28px;} small{color:#888;font-weight:normal;}
  table{border-collapse:collapse;width:100%;background:#fff;margin:8px 0;}
  th,td{border:1px solid #e2e2e2;padding:4px 8px;text-align:right;white-space:nowrap;}
  th:first-child,td:first-child{text-align:left;}
  thead th{background:#f0f0f0;position:sticky;top:0;}
  .pos{color:#c62828;} .neg{color:#2e7d32;}   /* A股惯例：涨红跌绿 */
  .rowpos td:nth-child(14){} .rowneg{background:#f6fbf6;}
  .meta{background:#f4f4f4;padding:10px 14px;border-radius:8px;line-height:1.7;font-size:13px;}
  details{margin:6px 0;} summary{cursor:pointer;color:#1565c0;}
  section{margin-bottom:30px;border-top:1px dashed #ddd;padding-top:8px;}
  .trades td{font-size:12px;padding:2px 6px;}
  .note{color:#666;font-size:12px;}
</style></head><body>
<h1>ETF 缠论跟踪回测：失效位严格执行 vs 留冗余</h1>
<div class="meta">
<b>口径</b>（与 ChanLens app 一致）：日线定方向（最新已确认买卖点）、30分定时机（pickSignal maxLag=10 + 分型右侧3根K确认）；入场=确认次日开盘；失效位=anchorOf（一/二买破一买低点、三买破中枢ZG，卖点对称）；盈利端统一=最近完成笔前高减1/3 + 动盈（trailLow 只上移，收盘跌破次日开盘清仓）；日线方向翻转次日开盘清仓。<br>
<b>对照组</b>：A 严格 | B0.5/B1/B2/B3 冗余 | C 破位后等30分同向买卖点确认。<br>
<b>无未来函数</b>：t 日计算只用 t 及以前数据，执行一律 t+1；目标/动盈用前一日收盘参照管当日盘中；逐日切片重新 analyze。<br>
<b>范围</b>：${Object.keys(all).length} 只 ETF，各合约起始见分表；V反=离场后 20 个交易日创持仓期新极端。不含手续费；空头为模拟（ETF 无法直接做空）。错过V反 = 多头离场后创新高 / 空头离场后创新低。
</div>

<h2>合并汇总（全部 ETF 交易合并）</h2>
${summaryTable(pooledM)}
<h3>相对严格版的差异</h3>
${deltaTable(pooledM)}
<h3>离场原因分布</h3>
<table><thead><tr><th>组</th><th>fail(失效)</th><th>trail(动盈)</th><th>flip(日线翻转)</th><th>failC(等30分确认)</th><th>endOfData</th></tr></thead><tbody>${reasonRows}</tbody></table>

<h2>结论</h2>
<div class="meta" id="conclusion">
<b>先说重要的：样本期内所有出场变体的单次期望都是负的</b> —— 问题主要不在失效位怎么执行，而在信号本身这一年不赚钱（模拟空头侧拖累明显，A 组空头 -0.55%/笔）。下面的结论只回答「相对差异」。<br><br>
<b>① 冗余的合理区间 = 0.5% 以内。</b> B0.5 对比 A：期望 -0.20% vs -0.25%、胜率 +4.1pp、错过V反 218→200、每ETF平均回撤 10.8%→10.6% —— 用一点小亏换来「不掉链子」，四个指标同向改善。<b>1% 开始纯粹多亏</b>：期望单调恶化（B1 -0.29% → B2 -0.32% → B3 -0.33%），盈亏比塌陷（1.03 → 0.78）；虽然错过V反继续减少（191→147），但换来的都是更深的单笔亏损。<br><br>
<b>② C 组（破位后等30分同向信号再走）总体期望最好（-0.14%）、回撤最低</b>，但拆开看优势全部来自空头侧（C 空头 -0.08% vs A 空头 -0.55%）；多头侧 C 反而比 A 差 0.18pp/笔。<br><br>
<b>③ 错过V型反转：严格执行确实最容易错过。</b> A 组 65% 的离场后 20 个交易日创新极值，B3 降到 57%，单调改善；但消灭错过V反的代价是平均亏损变深。<br><br>
<b>④ 对实盘（只能做多）的建议：</b>只看多头，A 与 B0.5 几乎无差（-0.01% vs -0.01%），冗余给到 0.5% 以内即可；超过 1% 没有收益、只有额外亏损。C 的收益全在空头侧，多头不必学。<br><br>
<span class="note">样本：26 只 ETF × 2025-11-24 ~ 2026-09-30（30分数据深度1年，信号窗口从 2025-11-24 起）；无手续费；空头为模拟（ETF 无法直接做空）；V反=离场后 20 个交易日创持仓期新高/新低。</span>
</div>

${etfSections}

${skipped.length ? `<h2>跳过</h2><p class="note">${skipped.map(s => s.code + '(' + s.why + ')').join('、')}</p>` : ''}
</body></html>`;

fs.writeFileSync(path.join(OUT_DIR, 'report.html'), html);

/* —— 控制台简报 —— */
console.log('group  n    win%   PL    exp%    mdd%   missV');
for (const g of GROUP_IDS) {
  const x = pooledM[g];
  if (!x.n) { console.log(g.padEnd(6) + '0'); continue; }
  console.log(g.padEnd(6) + String(x.n).padEnd(5) + (x.winRate * 100).toFixed(1).padStart(5) + ' ' +
    fmtX(x.pl).padStart(6) + ' ' + (x.exp * 100).toFixed(2).padStart(6) + ' ' + (x.mdd * 100).toFixed(2).padStart(7) +
    String(x.missedV).padStart(6));
}
console.log('report.html written');
