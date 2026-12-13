/* 只读诊断：002491 30 分钟，复现「入场 11.83 但动盈 23.31」 */
const fs = require('fs');
const Chan = require('D:/Trading/plugins/chanlens/core/chan.js');
const CLScanner = require('D:/Trading/plugins/chanlens/core/scanner.js').CLScanner;
const CLTrack = require('D:/Trading/plugins/chanlens/core/track.js').CLTrack || require('D:/Trading/plugins/chanlens/core/track.js');

const SRC = process.argv[2];
const raw = fs.readFileSync(SRC, 'utf8');
/* 文件里可能有多段 JSON（工具附带的说明/候选卡片），逐个顶层对象试解析，取含 Rows 的那个 */
function firstJsonWithRows(s) {
  let start = s.indexOf('{');
  while (start >= 0) {
    let depth = 0, inStr = false, esc = false;
    for (let p = start; p < s.length; p++) {
      const ch = s[p];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') inStr = true;
      else if (ch === '{') depth++;
      else if (ch === '}') {
        depth--;
        if (depth === 0) {
          try {
            const obj = JSON.parse(s.slice(start, p + 1));
            if (obj && (obj.Rows || obj.rows)) return obj;
          } catch (e) { /* 继续找下一个 */ }
          break;
        }
      }
    }
    start = s.indexOf('{', start + 1);
  }
  return null;
}
const o = firstJsonWithRows(raw);
if (!o) { console.error('未找到含 Rows 的 JSON'); process.exit(1); }
const rows = o.Rows || o.rows;
console.log('K线根数', rows.length, '首', rows[0].Date || rows[0].Data, '末', rows[rows.length - 1].Date || rows[rows.length - 1].Data);

const pad = n => String(n).padStart(2, '0');
const ks = rows.map(r => {
  const d = String(r.Date || r.Data || r.d);
  const sec = +r.Second;
  const hh = Math.floor(sec / 3600), mm = Math.floor((sec % 3600) / 60);
  const t = d.slice(0, 4) + '-' + d.slice(4, 6) + '-' + d.slice(6, 8) + ' ' + pad(hh) + ':' + pad(mm);
  return { t, o: +r.Open, h: +r.High, l: +r.Low, c: +r.Close, v: +r.Volume };
});
console.log('区间', ks[0].t, '→', ks[ks.length - 1].t, '现价', ks[ks.length - 1].c);
const peak = ks.reduce((a, b) => (b.h > a.h ? b : a));
console.log('区间最高', peak.h, '@', peak.t, '｜最低', ks.reduce((a, b) => (b.l < a.l ? b : a)).l);

const res = Chan.analyze(ks, {});
const bis = res.bis || [];
const zss = res.zhongshus || [];
console.log('\n笔数', bis.length, '中枢数', zss.length);
console.log('末3笔：');
bis.slice(-3).forEach((b, k) => {
  const n = bis.length - 3 + k;
  console.log('  #' + n, b.dir > 0 ? '上' : '下', b.startK, '→', b.endK, '价', b.startPrice, '→', b.endPrice,
    '高低', b.low, b.high, '确认', b.confirmed);
});

/* 找最近的一买/三买（不管 maxLag） */
function collect() {
  return (res.points || []).slice().sort((a, b) =>
    (b.readyK != null ? b.readyK : b.markK) - (a.readyK != null ? a.readyK : a.markK));
}
const all = collect();
console.log('\n买卖点总数', all.length);
console.log('最近 5 个：');
all.slice(0, 5).forEach(s => {
  console.log('  ' + (s.type > 0 ? '买' : '卖') + ' L' + s.level, 'note=' + (s.note || ''),
    'markK=' + s.markK, 'readyK=' + s.readyK, 'price=' + s.price,
    't=' + ((ks[s.markK] || {}).t || '?'));
});

/* 当前扫描结果（maxLag=10） */
const sig = CLScanner.pickSignal(ks, res, { maxLag: 10 });
console.log('\npickSignal（maxLag=10）:', sig && !sig.none
  ? 'L' + sig.level + ' ' + (sig.type > 0 ? '买' : '卖') + ' markK=' + sig.markK + ' note=' + (sig.note || '') +
    ' entry(lastClose)=' + (sig.refs && sig.refs.lastClose) + ' lastK=' + (ks.length - 1)
  : '无信号');

/* 关键：refsFor 在「markK 有效」与「markK=null」下的差异 */
const entry = 11.83;
for (const mk of [sig ? sig.markK : null, null]) {
  const rr = CLScanner.refsFor(ks, res, 1, entry, mk);
  console.log('refsFor(dir=+1, entry=' + entry + ', markK=' + mk + ') → trailLow=' + rr.trailLow +
    ' stopBuy=' + rr.stopBuy);
}

/* 全历史 dir<0 且 low>11.83 的笔，取 max —— 复现 23.31 的来源 */
const cand = bis.filter(b => b.dir < 0 && b.low > entry);
console.log('\n满足「下跌笔 且 low > 11.83」的笔数', cand.length);
cand.slice().sort((a, b) => b.low - a.low).slice(0, 5).forEach(b => {
  console.log('  low=' + b.low, 'startK=' + b.startK, 'endK=' + b.endK, 't=' + (ks[b.startK] || {}).t);
});

/* 反推 bars=559 对应哪根 K 线 */
if (ks.length > 560) {
  const idx = ks.length - 1 - 559;
  console.log('\nbars=559 反推 startK=' + idx + ' → ' + (ks[idx] || {}).t + ' 收 ' + (ks[idx] || {}).c);
} else {
  console.log('\n数组长度 ' + ks.length + ' < 560，本区间算不出 559 根');
}
