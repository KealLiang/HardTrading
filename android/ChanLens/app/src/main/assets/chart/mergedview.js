/* ==========================================================================
 * mergedview.js —— 「缠论 K 线」显示视图（纯显示层变换）
 *
 * 缠论要求先做「K 线包含处理」，得到的合并序列（merged）才是分型/笔/线段/
 * 中枢/背驰的真正输入。本模块只负责把这段已经算好的 merged 序列，变换成
 * 一份「可以直接交给 renderer 画」的 K 线 + 结果副本：
 *
 *   - 每根缠论 K 线 = 合并区间首根开盘 + 末根收盘，高低取合并后的 [low, high]
 *   - 成交量/成交额取区间之和；MACD 按区间末根采样（数值不变，只压缩横坐标）
 *   - 所有结构下标字段（_k / mi / startK / endK / targetK / readyK）重映射到新下标
 *
 * 判定结果一个字节都不改，纯显示切换，因此不会引入任何未来函数风险。
 * 无 DOM 依赖，Node 里可直接单测。
 * ========================================================================== */
'use strict';

(function (g) {
  'use strict';

  function build(klines, res) {
    var merged = (res && res.merged) || [];
    if (!merged.length || !klines || !klines.length) {
      return { klines: klines, result: res };
    }

    var map = new Array(klines.length);      // 原始下标 → 缠论 K 线下标
    var mk = [];
    for (var i = 0; i < merged.length; i++) {
      var m = merged[i];
      var a = klines[m.si], b = klines[m.ei];
      if (!a || !b) continue;
      var idx = mk.length, v = 0, amt = 0;
      for (var j = m.si; j <= m.ei; j++) {
        map[j] = idx;
        v += (klines[j].v || 0);
        amt += (klines[j].a || 0);
      }
      /* 2.6.3（显示层修正）：合并结果塌缩成一个点时，用被合并原始 K 的实际
         覆盖面来画。缠论「向上取高高」遇到一字板 —— 当前 K 高=低、完全贴在
         前一根顶端 —— low = max(prev.low, cur.low) 会被抬到 high，整根大阳线
         塌成一个点。实测同星科技 301252 的 30m：12-09 那根吞 10 根、丢掉
         43.35→52.63 共 9.28 元；11-24 同类，丢 7.08 元（都是 20% 涨停日）。
         只改 mk（画图用的这份副本）的 h/l；res 里的分型/笔/中枢/买卖点
         一律不动，判定结果与回测口径完全不变。吞 1 根的一字板不修正
         （它本来就是一个价位）。 */
      var h = m.high, l = m.low, fixed = false;
      if (m.high === m.low && m.ei > m.si) {
        for (var q = m.si; q <= m.ei; q++) {
          var kq = klines[q];
          if (!kq) continue;                       /* 索引与 klines 错位时不炸，退回原值 */
          if (isFinite(kq.l) && kq.l < l) l = kq.l;
          if (isFinite(kq.h) && kq.h > h) h = kq.h;
        }
        /* 全天一字板（原始覆盖也是一个点）不算修正，别给它挂标记 */
        fixed = (h !== m.high || l !== m.low);
      }
      mk.push({
        t: b.t, _t: b._t, _n: (m.ei - m.si + 1),   // _n = 这根缠论K线吞掉了几根原始K
        _fix: fixed,                               // _fix = 高低点被原始覆盖撑开过（仅显示层）
        _sl: m.low, _sh: m.high,                   // 结构层的真实区间（塌缩时两点相等）
        o: a.o, c: b.c, h: h, l: l,
        v: v, a: amt, pct: b.pct, turn: b.turn
      });
    }
    if (!mk.length) return { klines: klines, result: res };

    function rm(v) { return (v == null || map[v] == null) ? v : map[v]; }
    function dup(arr, fields) {
      return (arr || []).map(function (o) {
        var n = {};
        for (var k in o) n[k] = o[k];
        fields.forEach(function (f) { if (n[f] != null) n[f] = rm(n[f]); });
        return n;
      });
    }
    function sample(src) {
      if (!src) return src;
      var out = new Array(mk.length);
      for (var i = 0; i < mk.length; i++) {
        var e = merged[i] ? merged[i].ei : i;
        out[i] = e < src.length ? src[e] : 0;
      }
      return out;
    }

    var view = {
      klines: mk,
      fractals: dup(res.fractals, ['_k', 'mi']),
      bis: dup(res.bis, ['startK', 'endK']),
      segs: dup(res.segs, ['startK', 'endK']),
      zhongshus: dup(res.zhongshus, ['startK', 'endK']),
      divergences: dup(res.divergences, ['targetK', 'startK', 'endK']),
      points: dup(res.points, ['_k', 'readyK']),
      macd: res.macd ? {
        hist: sample(res.macd.hist), dif: sample(res.macd.dif), dea: sample(res.macd.dea)
      } : null,
      opts: res.opts, stats: res.stats, merged: merged
    };
    return { klines: mk, result: view };
  }

  g.CLMergedView = { build: build };
})(typeof self !== 'undefined' ? self : this);
