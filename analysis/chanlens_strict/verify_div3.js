/**
 * verify_div3.js —— 背驰信号的前视审计 + 稳定性审计
 *
 * 回答两个问题：
 *   A. 记录里的 ratio 是不是「当时（discT 收盘）只用已知数据」算出来的？
 *      做法：抽 N 个信号，独立重算 analyze(ks.slice(0, discT+1))，比较 ratio。
 *            另做一次「只喂到 discT」与「喂到 discT+60」的比值对照，
 *            量化「信号事后是否会变/消失」。
 *   B. 与引擎自带信号集是否同口径？
 *      做法：读 tmp/pack_daily_stock.json 的 level=1 买点，与 bt_div 明细按
 *            code + readyK 求交并差。
 *
 * 用法：node verify_div3.js [样本数，默认 30]
 */
const fs = require('fs');
const path = require('path');
const L = require('./lib.js');
const Chan = require('D:/Trading/plugins/chanlens/core/chan.js');

const N_SAMPLE = +(process.argv[2] || 30);
const SRC = L.DIR_S;
const MIN_DATE = '2005-01-01';

/* ---- 独立复刻力度与结构（不复用 bt_div.js，避免循环自证） ---- */
function segSame(H, p) {
  const a = Math.max(0, Math.min(p.startK, p.endK));
  const b = Math.min(H.length - 1, Math.max(p.startK, p.endK));
  let s = 0;
  for (let i = a; i <= b; i++) {
    const h = H[i] || 0;
    if (p.dir > 0 ? h > 0 : h < 0) s += Math.abs(h);
  }
  return s;
}
function priceAmp(p) { return Math.abs(p.endPrice - p.startPrice); }

/* 在 parts 中找 a/c 同向、重叠、创新极值的三笔窗口，返回 dir=该方向的比值 */
function ratioAt(parts, H, readyK, dir) {
  for (let i = 0; i + 2 < parts.length; i++) {
    const a = parts[i], m = parts[i + 1], c = parts[i + 2];
    if (c.endK !== readyK) continue;
    if (a.dir !== c.dir || a.dir !== dir) continue;
    const ZD = Math.max(a.low, m.low, c.low), ZG = Math.min(a.high, m.high, c.high);
    if (ZD >= ZG) continue;
    const ext = dir > 0 ? c.high > a.high : c.low < a.low;
    if (!ext) continue;
    const A = segSame(H, a), C = segSame(H, c);
    if (A > 0 && C > 0) return { r: C / A, basis: 'macd' };
    if (priceAmp(a) > 0) return { r: priceAmp(c) / priceAmp(a), basis: 'amp' };
    return { r: null, basis: 'none' };
  }
  return null;      // 该 readyK 在当前 parts 中已不存在（笔被重排掉）
}

/* ---- 读明细，每只票抽 1 个，共 N_SAMPLE 个 ---- */
const D = JSON.parse(fs.readFileSync(path.join(__dirname, 'out/bt_div_stock.json'), 'utf8'));
const pool = D.rows.filter(z => z.dir < 0 && z.ratio.macdSame != null && z.ratio.macdSame < 0.85);
const byCode = new Map();
for (const z of pool) if (!byCode.has(z.code)) byCode.set(z.code, z);
const codes = [...byCode.keys()].slice(0, N_SAMPLE);
const samples = codes.map(c => byCode.get(c));

console.log('══ 前视审计 A：ratio 是否来自「当时切片」 ══');
console.log('抽样 ' + samples.length + ' 个信号（每只票 1 个，均为 <0.85 一买）');
console.log('代码    readyK  discT  lag  记录ratio  切片重算  一致  60根后ratio  60根后仍背驰');

let okA = 0, missAt60 = 0, driftAt60 = 0, stillDiv60 = 0;
const drifts = [];

for (const z of samples) {
  let ks;
  try { ks = L.loadDaily(z.code, SRC); } catch (e) { console.log(z.code + ' 加载失败'); continue; }
  ks = ks.filter(k => k.date >= MIN_DATE);

  /* 切片到 discT（信号确认当根，收盘后决策） */
  const resA = Chan.analyze(ks.slice(0, z.discT + 1), {});
  const rA = ratioAt(resA.parts, resA.macd.hist, z.readyK, z.dir);

  /* 切片到 discT+60（两个月后，看结构有没有变） */
  const t60 = Math.min(ks.length - 1, z.discT + 60);
  const resB = Chan.analyze(ks.slice(0, t60 + 1), {});
  const rB = ratioAt(resB.parts, resB.macd.hist, z.readyK, z.dir);

  const ok = rA && Math.abs(rA.r - z.ratio.macdSame) < 1e-9;
  if (ok) okA++;

  let s60 = '—', s60div = '—';
  if (!rB) { missAt60++; s60 = '笔已消失'; s60div = '否'; }
  else {
    const d = rB.r - z.ratio.macdSame;
    if (Math.abs(d) > 1e-9) { driftAt60++; drifts.push(Math.abs(d)); }
    if (rB.r < 0.85) stillDiv60++;
    s60 = rB.r.toFixed(3);
    s60div = rB.r < 0.85 ? '是' : '否';
  }

  console.log(z.code.padEnd(7) + String(z.readyK).padStart(6) + String(z.discT).padStart(7) +
    String(z.discT - z.readyK).padStart(5) +
    z.ratio.macdSame.toFixed(4).padStart(11) +
    (rA ? rA.r.toFixed(4) : 'null').padStart(11) +
    (ok ? '   ✓' : '   ✗').padStart(6) +
    s60.padStart(12) + s60div.padStart(11));
}

console.log('');
console.log('切片重算完全一致：' + okA + '/' + samples.length);
console.log('60 根后该三笔窗口仍存在：' + (samples.length - missAt60) + '/' + samples.length +
  '；其中 ratio 有变化：' + driftAt60 + '；仍判背驰(<0.85)：' + stillDiv60);
if (drifts.length) {
  const sorted = drifts.slice().sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)];
  console.log('  比值漂移幅度 中位 ' + med.toFixed(4) + '  最大 ' + sorted[sorted.length - 1].toFixed(4));
}

/* ---- B. 与引擎信号集比对 ---- */
console.log('');
console.log('══ 前视审计 B：与引擎自带 level=1 买点比对 ══');
const packs = JSON.parse(fs.readFileSync(path.join(__dirname, 'tmp/pack_daily_stock.json'), 'utf8')).packs;
const eng = [];
for (const p of packs) for (const s of (p.buy || [])) if (s.level === 1) {
  const rk = s.readyK != null ? s.readyK : s.markK;
  eng.push({ code: p.code, rk, lag: (s.discT != null && rk != null) ? s.discT - rk : null });
}
const lagDist = {};
for (const z of eng) {
  const k = z.lag == null ? 'null' : (z.lag <= 1 ? String(z.lag) : '>1');
  lagDist[k] = (lagDist[k] || 0) + 1;
}
console.log('引擎 level=1 总数 ' + eng.length + '，lag 分布 ' + JSON.stringify(lagDist));
console.log('（lag>1 是引擎在历史回放里"补记"的信号，回测必须剔除）');

const engLag1 = new Set(eng.filter(z => z.lag === 1).map(z => z.code + ':' + z.rk));
const mineSet = new Set(pool.map(z => z.code + ':' + z.readyK));
let inter = 0, onlyMine = 0, onlyEng = 0;
for (const k of mineSet) (engLag1.has(k) ? inter++ : onlyMine++);
for (const k of engLag1) if (!mineSet.has(k)) onlyEng++;

console.log('复现集 ' + mineSet.size + ' 笔 vs 引擎 lag=1 集 ' + engLag1.size + ' 笔');
console.log('  交集 ' + inter + '｜仅复现有 ' + onlyMine + '｜仅引擎有 ' + onlyEng);
console.log('');
console.log('判读：');
console.log('  · A 全部一致 + B 的「仅复现有」为 0 → ratio 用的是当时数据，没有前视；');
console.log('  · B 的「仅引擎有」是引擎的退化分支（A=0 时用价格幅度），口径差异，不影响阈值对比；');
console.log('  · 「60 根后」一列衡量的是历史重算，不是前视：信号确认时是对的，');
console.log('    但后续笔若延伸/重排，同一位置可能不再被判背驰，实盘会遇到"信号消失"。');
