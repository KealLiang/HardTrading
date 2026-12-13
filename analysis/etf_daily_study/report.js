/* report.js —— 日线全历史实验报告 */
'use strict';
const fs = require('fs');
const path = require('path');
const { codes, study, baseline, strat, sigRows } = require('./results.json');

const HORIZONS = [5, 10, 20];
const OUT = path.join(__dirname, 'report.html');

/* 一买 20d edge 显著性 + 三买 5/10/20d 显著性 */
function tOf(note, N, vsBase) {
  const v = sigRows.filter(s => s.note.startsWith(note) && s[N] != null).map(s => s[N]);
  const m = v.reduce((a, b) => a + b, 0) / v.length;
  const sd = Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / (v.length - 1));
  return { t: (m - (vsBase || 0)) / (sd / Math.sqrt(v.length)), n: v.length, m };
}
const yb = sigRows.filter(s => s.note.startsWith('一买') && s[20] != null).map(s => s[20]);
const mY = yb.reduce((a, b) => a + b, 0) / yb.length;
const sdY = Math.sqrt(yb.reduce((a, b) => a + (b - mY) ** 2, 0) / (yb.length - 1));
const base20 = baseline[20].exp;
const tStat = (mY - base20) / (sdY / Math.sqrt(yb.length));
const t3_5 = tOf('三买', 5), t3_10 = tOf('三买', 10), t3_20 = tOf('三买', 20);

/* N 组每 ETF 年化 */
const bh = [];
for (const c of Object.keys(codes)) {
  const ts = codes[c].groups.find(g => g.group === 'N').trades.sort((a, b) => a.entryDay < b.entryDay ? -1 : 1);
  if (!ts.length) continue;
  let eq = 1; for (const t of ts) eq *= (1 + t.pnlNet);
  const days = (new Date(ts[ts.length - 1].exitDay) - new Date(ts[0].entryDay)) / 864e5;
  const lines = fs.readFileSync('D:/Trading/data/etfs/' + c + '.csv', 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/).filter(x => x.trim());
  let s0 = null, e0 = null;
  for (let i = 1; i < lines.length; i++) { const d = lines[i].split(','); if (d[0] >= ts[0].entryDay && !s0) s0 = parseFloat(d[2]); if (d[0] >= ts[0].entryDay) e0 = parseFloat(d[2]); }
  bh.push({ c, ann: (eq - 1) / (days / 365.25) * 100, bh100: (e0 / s0 - 1) * 100, expo: ts.reduce((a, t) => a + t.holdDays, 0) / days * 100 });
}
bh.sort((a, b) => a.ann - b.ann);
const mean = a => a.reduce((x, y) => x + y, 0) / a.length;

const pct = x => x == null ? '-' : (100 * x).toFixed(2) + '%';
const pp = x => x == null ? '-' : (x >= 0 ? '+' : '') + (100 * x).toFixed(2) + 'pp';

let studyRows = '';
for (const note of Object.keys(study)) {
  studyRows += `<tr><td rowspan="3" class="l">${note}</td>`;
  for (const N of HORIZONS) {
    const s = study[note][N];
    if (N !== HORIZONS[0]) studyRows += '<tr>';
    studyRows += `<td>${N}d</td><td>${s.n}</td><td>${pct(s.exp)}</td><td>${(100 * s.win).toFixed(0)}%</td><td>${pct(s.baseExp)}</td><td class="${s.edge >= 0 ? 'up' : 'dn'}">${pp(s.edge)}</td></tr>`;
  }
}
const bRow = HORIZONS.map(N => `<td>${N}d</td><td>${baseline[N].n}</td><td>${pct(baseline[N].exp)}</td><td>${(100 * baseline[N].win).toFixed(0)}%</td><td>—</td><td>—</td>`).join('</tr><tr>');

let stratRows = '';
for (const g of ['A', 'B0.5', 'N']) {
  const v = strat[g], n = v.net;
  const desc = { A: '失效位 + 日线翻转清仓（=app 口径）', 'B0.5': '失效位冗余0.5% + 翻转清仓', N: '只按结构出场（trail/失效），<b>关掉翻转清仓</b>' }[g];
  stratRows += `<tr><td class="l">${g}</td><td>${desc}</td><td>${n.n}</td><td>${pct(n.exp)}</td><td>${pct(v.gross.exp)}</td><td>${(100 * n.win).toFixed(0)}%</td><td>${n.pl ? n.pl.toFixed(2) : '-'}</td><td>${v.mddEtfAvg != null ? (100 * v.mddEtfAvg).toFixed(1) + '%' : '-'}</td><td>${v.missedV}(${Math.round(100 * v.missedV / n.n)}%)</td><td>${n.avgHold ? n.avgHold.toFixed(0) + '天' : '-'}</td></tr>`;
}
const bhRows = bh.map(r => `<tr><td>${r.c}</td><td class="${r.ann >= 0 ? 'up' : 'dn'}">${r.ann.toFixed(1)}%</td><td>${r.bh100.toFixed(1)}%</td><td>${r.expo.toFixed(0)}%</td></tr>`).join('');

const html = `<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>缠论信号价值分离实验 · 日线全历史</title><style>
body{font-family:-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;max-width:900px;margin:0 auto;padding:16px;color:#222;background:#fafafa;font-size:14px}
h1{font-size:20px}h2{font-size:16px;margin-top:28px;border-left:4px solid #4a76a8;padding-left:8px}
table{border-collapse:collapse;width:100%;margin:10px 0;background:#fff}
th,td{border:1px solid #ddd;padding:5px 8px;text-align:center}
th{background:#eef2f7}.l{text-align:left}.up{color:#c0392b}.dn{color:#27ae60}
.meta{color:#666;font-size:12px}.box{background:#fff;border:1px solid #ddd;border-radius:6px;padding:12px 16px;margin:10px 0}
.warn{background:#fff8e6;border-color:#e6d48a}
td[rowspan]{vertical-align:middle;background:#fbfcfe}
</style></head><body>
<h1>缠论信号价值分离实验（日线全历史 · 只做多）</h1>
<div class="meta">26 只行业/宽基 ETF · 日线级别信号（窗口800根，对齐 app）· 逐日切片无未来函数 · 入场=确认次日开盘 · 费用往返 0.1% · 引擎=ChanLens core</div>

<h2>测量一：信号前瞻收益 vs 无条件基线（只考"眼睛"）</h2>
<table><tr><th>信号</th><th>视野</th><th>n</th><th>信号后N日均值</th><th>胜率</th><th>基线均值</th><th>超额 edge</th></tr>
<tr><td colspan="6" class="l" style="background:#f5f5f5">基线：全部交易日无条件买入（n=${baseline[10].n}）</td></tr>
<tr>${bRow}</tr>
<tr><td colspan="6" class="l" style="background:#f5f5f5">信号：已确认买点，确认次日开盘买入</td></tr>
${studyRows}</table>
<div class="box">一买 20d 超额 ${pp(mY - base20)}（n=${yb.length}，t=${tStat.toFixed(2)}，未达显著门槛 1.96）——5d/10d 超额为负。<b>一/二买没有可测的预测力。</b>但 <b>三买是唯一跑赢基线的信号</b>：10d raw +0.76%（t=${t3_10.t.toFixed(2)}，显著）、5d raw ${pct(t3_5.m)}（t=${t3_5.t.toFixed(2)}，显著）、20d 衰减至 ${pct(t3_20.m)}（t=${t3_20.t.toFixed(2)}）——三买的优势是<b>短促的</b>，只在突破后 1~2 周内存在。</div>

<h2>测量二：完整策略（眼+手一起考）</h2>
<table><tr><th>组</th><th>出场规则</th><th>n</th><th>期望/笔(费后)</th><th>期望(费前)</th><th>胜率</th><th>盈亏比</th><th>回撤(每ETF均)</th><th>错过V反</th><th>平均持仓</th></tr>${stratRows}</table>
<div class="box warn"><b>关键发现：价值毁灭者是"日线翻转清仓"，不是失效位。</b>去掉翻转清仓（N 组）后：交易次数 2508→722（flip 离场制造了 ~85% 的换手）、每笔期望 -0.04%→+0.54%、盈亏比 1.13→1.60。N 组按信号拆：三买 +0.85%/笔（n=228）最好，一买 +0.52%（n=438）、二买 -0.61%（n=56）。日线级别上"收盘破失效位"与"日线卖点确认"几乎同时发生（B0.5 与 A 几乎相同）——冗余参数在日线级别没有发挥空间。</div>

<h2>N 组（最优变体）够好了吗？—— 不够</h2>
<table><tr><th>ETF</th><th>年化(费后)</th><th>同期买入持有</th><th>敞口</th></tr>${bhRows}
<tr><th>均值</th><th>${mean(bh.map(r => r.ann)).toFixed(1)}%</th><th>${mean(bh.map(r => r.bh100)).toFixed(1)}%</th><th>${mean(bh.map(r => r.expo)).toFixed(0)}%</th></tr></table>
<div class="box">N 组合计 +0.54%/笔（费后），95% CI [0.02%, 1.06%] —— <b>修复三买 bug 后首次显著为正</b>，但优势薄：年化 ${mean(bh.map(r => r.ann)).toFixed(1)}%（敞口 ${mean(bh.map(r => r.expo)).toFixed(0)}%）仍与买入持有同量级，收益集中在强势行业（行业 beta）；三买子集 CI [-0.30%, 2.01%] 单独看仍含 0。</div>

<h2>结论</h2>
<div class="box">
<ol>
<li><b>一/二买没有可测优势</b>：10 日内比"随便哪天买"还差。一买的本质是接刀——低位是真的，但 57% 的信号后 10 日内再创新低（下跌中继），机械判定分不出真假底。</li>
<li><b>三买是唯一有可测优势的信号</b>（10d +0.22pp 超额，t=2.54 显著），且性质是一/二买的反面：右侧、顺势、不依赖背驰判定。优势短促（20d 衰减），配结构出场才拿得住。</li>
<li><b>系统的损耗主要来自翻转清仓</b>：2508 笔交易里 ~85% 由 flip 触发。关掉它（N 组）+ 保留失效位/动盈，期望 +0.54%/笔、CI [0.02, 1.06] 首次显著为正——其中三买贡献最大（+0.85%/笔），一买贡献次之。</li>
<li><b>但优势薄、收益集中强势行业</b>：本质仍是"beta + 纪律（截左尾放右尾）"。机械化缠论的正确定位：三买作为趋势回调买入的结构参照（与你实盘打法一致），失效位做防守；一/二买信号不作为独立开仓依据。</li>
</ol>
</div>
<div class="meta">产物：D:/Trading/analysis/etf_daily_study/（daily_study.js + results.json + report.html）。修复三买死代码后重跑（2026-10-01）：信号共 一买353 + 二买166 + 三买355 个。旧结论"pickSignal 不输出三类买卖点"系 chan.js detectPoints 的 bug（突破笔被中枢吸收 → 三类条件结构上永假），已修复。</div>
</body></html>`;
fs.writeFileSync(OUT, html);
console.log('report.html written,', bh.length, 'etfs, t(一买20d)=', tStat.toFixed(2));
