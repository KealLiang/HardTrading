/* ==========================================================================
 * tests/test_scanner.js —— CLScanner.refsFor 单元测试（2.5.1 新增）
 * 运行： node tests/test_scanner.js
 *
 * 只测纯函数，不发网络请求。核心是钉住 2.5.1 修的动盈污染 bug：
 *   markK（信号标记位）缺失时，旧实现 `markK == null || ...` 恒真 →
 *   把信号之前几个月的历史反向笔全吸进来当动盈（002491 实测 12.13 的现价
 *   动盈算成 23.31，条件单 23.17，建卡即「已触发」→ 此后永久静默）。
 * ========================================================================== */
'use strict';
const path = require('path');

global.self = global;
require(path.join(__dirname, '..', 'core', 'chan.js'));
require(path.join(__dirname, '..', 'core', 'scanner.js'));
const S = global.CLScanner;

let passed = 0, failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  ✓ ' + name); }
  else { failed++; console.log('  ✗ ' + name + (extra !== undefined ? '  → ' + JSON.stringify(extra) : '')); }
}
function group(name) { console.log('\n' + name); }

const ks = Array.from({ length: 40 }, (_, i) => ({ t: 'd' + i, o: 10, h: 11, l: 9, c: 10 }));

/* 两份反向笔：5~8 是「信号之前」的高位笔（低点 23.31），30~33 是建卡之后的新低 */
const res = { bis: [
  { dir: -1, startK: 5,  endK: 8,  low: 23.31, high: 25 },
  { dir: -1, startK: 30, endK: 33, low: 12.5,  high: 13 }
]};

group('refsFor —— 只看 markK 之后的反向笔（2.5.1 动盈污染修复）');
check('markK=30：只取 30 那笔的低点 12.5（信号前 23.31 不算）',
      S.refsFor(ks, res, 1, 11.83, 30).trailLow === 12.5,
      S.refsFor(ks, res, 1, 11.83, 30).trailLow);
check('markK=null：返回 null —— 宁可不给动盈，也不给信号前几个月的历史结构',
      S.refsFor(ks, res, 1, 11.83, null).trailLow === null,
      S.refsFor(ks, res, 1, 11.83, null).trailLow);
check('旧 bug 值 23.31 在任何路径下都不再出现（002491 实测值）',
      S.refsFor(ks, res, 1, 11.83, null).trailLow !== 23.31 &&
      S.refsFor(ks, res, 1, 11.83, 30).trailLow !== 23.31);
check('markK 之后的低点若仍低于入场价，同样不算（12.5 → 11.5 时为空）',
      S.refsFor(ks, { bis: [{ dir: -1, startK: 30, endK: 33, low: 11.5, high: 12 }] },
                1, 11.83, 30).trailLow === null);
check('startK < markK 的笔一律跳过（20 那笔 23.31 不算）',
      S.refsFor(ks, { bis: [
        { dir: -1, startK: 20, endK: 25, low: 23.31, high: 25 },
        { dir: -1, startK: 30, endK: 33, low: 12.5,  high: 13 }
      ] }, 1, 11.83, 30).trailLow === 12.5);
check('markK 落在最后一根之后（还没有新笔）→ null，不是「全部历史」',
      S.refsFor(ks, res, 1, 11.83, 38).trailLow === null);

group('refsFor —— 空头对称');
const resS = { bis: [
  { dir: 1, startK: 5,  endK: 8,  low: 8,  high: 9.2 },     // 信号之前的高位笔？
  { dir: 1, startK: 30, endK: 33, low: 9.5, high: 9.9 }     // 建卡之后的反弹高点
]};
/* 空头：动盈取「高点 < 入场价」的最近正向笔，只下移 */
check('空头 markK=30：取 9.9（< 入场 10.5）',
      S.refsFor(ks, resS, -1, 10.5, 30).trailHigh === 9.9,
      S.refsFor(ks, resS, -1, 10.5, 30).trailHigh);
check('空头 markK=null：返回 null（对称，不吸历史）',
      S.refsFor(ks, resS, -1, 10.5, null).trailHigh === null,
      S.refsFor(ks, resS, -1, 10.5, null).trailHigh);

group('refsFor —— 防御：空输入');
check('无 K 线 → 全 null', JSON.stringify(S.refsFor([], res, 1, 11.83, 30)) ===
      JSON.stringify({ trailLow: null, trailHigh: null, targetHigh: null, targetLow: null }));
check('无 res → 不抛错', S.refsFor(ks, null, 1, 11.83, 30).trailLow === null);

/* ==========================================================================
 * 2.6.0：滑动窗口锚点
 * 追踪推进用的窗口恒定 TRACK_LIMIT 根、随时间往后滑，而 markK / startK 是
 * **建卡那一刻的数组下标**。窗口滑 1 根，同一个下标指向的 K 线就往回退 1 根：
 *   · bars = len-1-startK 永远等于建卡那天的数 → 时间单永不到期
 *   · refsFor 的「信号之后」过滤越过越严 → 动盈变 null，条件单退回失效位
 * 实测：26 只 ETF、30m、263 个建卡点，bars 100% 冻结；动盈 271 次判定与
 * 按时间戳重定位的结果不一致。修复见 CLScanner.idxOfT / resolveMarkK。
 * ========================================================================== */
group('idxOfT —— 时间戳定位下标（2.6.0）');
const tk = [{ t: '2026-11-20' }, { t: '2026-11-21' }, { t: '2026-11-24' }];
check('精确匹配返回下标', S.idxOfT(tk, '2026-11-21') === 1, S.idxOfT(tk, '2026-11-21'));
check('带时分的 t 落在同一天的 K 上（跨源格式差异兜底）',
      S.idxOfT(tk, '2026-11-24 00:00:00') === 2, S.idxOfT(tk, '2026-11-24 00:00:00'));
check('找不到 → -1', S.idxOfT(tk, '2026-12-01') === -1);
check('空输入 / 空 t → -1', S.idxOfT([], '2026-11-20') === -1 && S.idxOfT(tk, '') === -1);

/* 2.6.1：分钟级时间串跨源写法不同（东财 '2026-11-20 10:00'、新浪 '2026-11-20 10:00:00'、
   某些源 '2026-11-20T10:00:00'）。旧实现只做原串比对，失配后掉到「只比日期」的兜底，
   一天 8 根 30m 会落到当天最后一根 —— bars 每天少算最多 7 根，看着像「根数不走」。 */
group('idxOfT —— 时间串归一化（2.6.1）');
const tkMin = [{ t: '2026-11-20 10:00' }, { t: '2026-11-20 10:30' },
               { t: '2026-11-20 11:00' }, { t: '2026-11-20 11:30' }];
check('带秒 / 带 T / 纯数字的同一时刻都命中同一根（不落到当天最后一根）',
      S.idxOfT(tkMin, '2026-11-20 10:00:00') === 0 &&
      S.idxOfT(tkMin, '2026-11-20T10:30:00') === 1 &&
      S.idxOfT(tkMin, '202611201100') === 2, [
        S.idxOfT(tkMin, '2026-11-20 10:00:00'),
        S.idxOfT(tkMin, '2026-11-20T10:30:00'),
        S.idxOfT(tkMin, '202611201100')]);
check('日线（只有日期）与带时分的 t 互认',
      S.idxOfT(tk, '2026-11-21 00:00:00') === 1 && S.idxOfT(tkMin, '2026-11-20') === 3,
      [S.idxOfT(tk, '2026-11-21 00:00:00'), S.idxOfT(tkMin, '2026-11-20')]);
check('分钟级时分对不上 → -1，不许退成同一天的其他根（否则 bars 每天少算几根）',
      S.idxOfT(tkMin, '2026-11-20 14:00') === -1 &&
      S.idxOfT(tkMin, '2026-11-19 10:00') === -1,
      [S.idxOfT(tkMin, '2026-11-20 14:00'), S.idxOfT(tkMin, '2026-11-19 10:00')]);

group('resolveMarkK —— 推进锚点（2.6.0）');
check('有 markT：按时间戳重定位，不认存档下标',
      S.resolveMarkK(tk, '2026-11-21', 99) === 1, S.resolveMarkK(tk, '2026-11-21', 99));
check('markT 早于窗口第一根（持有超过窗口长度）→ 0，窗口内全在信号之后',
      S.resolveMarkK(tk, '2026-01-05', 7) === 0, S.resolveMarkK(tk, '2026-01-05', 7));
check('老记录没有 markT → 退回存档下标（宁可什么都不给，也不给错的）',
      S.resolveMarkK(tk, null, 2) === 2);
check('markT 格式完全对不上 → 也退回存档下标（不瞎猜成 0）',
      S.resolveMarkK(tk, '完全不是时间', 2) === 2, S.resolveMarkK(tk, '完全不是时间', 2));

group('滑动窗口回归 —— bars 不再冻住、动盈不再静默消失（2.6.0）');
const fs = require('fs');
const D = JSON.parse(fs.readFileSync(
  path.join(__dirname, '..', 'tools', 'testdata', '600519_daily.json'), 'utf8')).klines;
const Chan = require(path.join(__dirname, '..', 'core', 'chan.js'));
/* 找一个「窗口末尾刚好有信号」的位置（pickSignal 只认最后 10 根内成立的信号），
   夹具固定 → 位置固定，不是随机取样 */
let END = -1, sig0 = null;
for (let e = 400; e <= 560; e++) {
  const w = D.slice(e - 400, e);
  const s = S.pickSignal(w, Chan.analyze(w, {}), { maxLag: 10 });
  if (s && s.markK != null) { END = e; sig0 = s; break; }
}
const W0 = D.slice(END - 400, END);            // 建卡时的窗口（长度 400）
check('夹具里确实有一个可用信号（否则下面的断言没有意义）', END > 0 && !!sig0, { END: END });
if (sig0) {
  const markK = sig0.markK, markT = W0[markK].t;
  const W1 = D.slice(END - 400 + 60, END + 60);  // 窗口滑走 60 根，长度仍是 400
  const barsOld = W1.length - 1 - markK;       // 旧口径（下标没跟着滑）
  const mkNow = S.resolveMarkK(W1, markT, markK);
  const barsNew = W1.length - 1 - mkNow;
  check('旧口径 bars 冻在建卡当天的数（' + barsOld + '）', barsOld === 399 - markK, barsOld);
  check('按时间戳重定位后 bars 正确 +60（' + barsOld + ' → ' + barsNew + '）',
        barsNew - barsOld === 60, { barsOld: barsOld, barsNew: barsNew });

  /* 动盈静默消失的最小复现：一笔起于「真实信号之后、但早于旧下标」的反向笔 ——
     旧下标把它整笔筛掉（→ null，条件单退回失效位），新锚点留得住。 */
  const entry = 100;
  const fake = { bis: [{ dir: -1, startK: mkNow + 5, endK: mkNow + 8,
                         low: entry + 1, high: entry + 3 }] };
  check('旧下标会把真实信号之后的笔误筛掉（动盈 null）',
        S.refsFor(W1, fake, 1, entry, markK).trailLow === null);
  check('按时间戳重定位后这笔算数（动盈 ' + (entry + 1) + '）',
        S.refsFor(W1, fake, 1, entry, mkNow).trailLow === entry + 1);
}

console.log('\n==============================================================');
console.log('结果：' + passed + ' 通过，' + failed + ' 失败');
console.log('==============================================================');
process.exit(failed ? 1 : 0);
