/* ==========================================================================
 * scanner.js —— 自选股批量缠论信号扫描
 *
 * 设计目标只有一个字：**省**。三层减负——
 *   1) 少取：每只只拉 limit 根（默认 200 根日线），远少于看图用的 800 根
 *   2) 增量：单个标的 freshMs（默认 30 分钟）内跳过，除非 force
 *   3) 持久化：结果写 storage，重开页面零请求直接显示上次结果
 * 另加并发控制 + 逐个回调，出结果就渲染，不等全部跑完。
 *
 * 依赖注入（fetcher / analyze），不碰 chrome.* 之外的任何东西，Node 里也能单测。
 * ========================================================================== */
'use strict';

(function (g) {
  'use strict';

  var KEY = 'chanlens.scan.v1';

  /** 缓存键：按周期分桶（'daily|600519'），切周期互不覆盖 */
  function keyOf(period, code) { return period + '|' + code; }

  function store() {
    try {
      return (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local)
        ? chrome.storage.local : null;
    } catch (e) { return null; }
  }

  /** @returns {Promise<{meta:{}, items:{}}>} */
  function load() {
    var s = store();
    if (!s) return Promise.resolve({ meta: {}, items: {} });
    return new Promise(function (resolve) {
      s.get(KEY, function (box) {
        var v = box && box[KEY];
        var data = (v && typeof v === 'object')
          ? { meta: v.meta || {}, items: v.items || {} }
          : { meta: {}, items: {} };
        migrate(data);
        resolve(data);
      });
    });
  }

  /** 旧版单层 code 键 → 按 item.period 迁入分桶键（只跑一次） */
  function migrate(data) {
    var moved = false;
    Object.keys(data.items).forEach(function (k) {
      if (k.indexOf('|') >= 0) return;
      var it = data.items[k];
      var p = it && it.period;
      if (p) { data.items[keyOf(p, k)] = it; delete data.items[k]; moved = true; }
      else { delete data.items[k]; moved = true; }   // 无法归属的旧数据直接丢
    });
    if (moved) save(data);
  }

  function save(data) {
    var s = store();
    if (!s) return;
    var box = {}; box[KEY] = data;
    try { s.set(box); } catch (e) { /* 忽略 */ }
  }

  function clear() { save({ meta: {}, items: {} }); }

  /** 只取某个周期的缓存：{[code]: sig}，供启动时零请求回显 */
  function loadFor(period) {
    return load().then(function (c) {
      var out = {}, items = c.items || {}, pre = period + '|';
      Object.keys(items).forEach(function (k) {
        if (k.indexOf(pre) === 0) out[k.slice(pre.length)] = items[k];
      });
      return out;
    });
  }

  /**
   * 某类买卖点自己的失效基准（全部取自已定型结构）：
   *   一类 = 买卖点自身价（一买低点 / 一卖高点）
   *   二类 = 它引用的那个一类极值（二买 → 一买低点；二卖 → 一卖高点，都记在 extra.b1）
   *   三类 = 中枢边（买 → 跌回中枢 ZG；卖 → 升回中枢 ZD）
   * 买/卖各取各的结构：一买低点和一卖高点本来就是两个不同的价位。
   */
  function anchorOf(p) {
    var ex = p.extra || {};
    if (p.level === 1) return p.price;
    if (p.level === 2) return (ex.b1 != null ? ex.b1 : p.price);
    return p.type > 0 ? (ex.zsZG != null ? ex.zsZG : null)
                      : (ex.zsZD != null ? ex.zsZD : null);
  }

  /** 取指定方向上最近的一个点（_k 最大）；没有就是 null */
  function lastPointOf(pts, type) {
    var best = null;
    pts.forEach(function (p) {
      if (type > 0 ? !(p.type > 0) : !(p.type < 0)) return;
      if (!best || p._k > best._k) best = p;
    });
    return best;
  }

  /**
   * 按方向算「动盈 + 目标」的参照（1.8.0，从 pickSignal 里抽出来）。
   * 跟踪中的标的要**持续**推进这两条线，而 pickSignal 挑的是「当前最佳信号」——
   * 行情走好后日线会转出反向信号（多头持仓后出现顶背驰），pickSignal 一换靶子，
   * 跟踪线就冻结了。所以推进必须走本函数：只认方向，不认信号。
   *   多头 trailLow  = max{ 回调笔低点 | 低点 > 入场 }   —— 只上移（回撤时取 max 不动）
   *   多头 targetHigh = 最近一根已完成向下笔的高点（= 最近前高）；已收在其上 → null
   *                    （前高被突破，上方没有结构参照，目标就该消失而不是挂在远处）
   *   空头对称。entry 缺省取最新收盘；**entry 只过滤动盈**（建卡后传 rec.entry 固定值），
   *   目标的突破判定永远用最新收盘。全部来自已定型笔，无未来函数。
   */
  function refsFor(klines, res, dir, entry, markK) {
    var ks = klines || [];
    if (!ks.length) return { trailLow: null, trailHigh: null, targetHigh: null, targetLow: null };
    if (entry == null) entry = ks[ks.length - 1].c;
    var last = ks[ks.length - 1].c;                  // 目标是否被突破按**现价**判
    var long = dir > 0;
    var trailLow = null, trailHigh = null;
    var bis = (res && res.bis) || [];
    for (var i = 0; i < bis.length; i++) {
      var b = bis[i];
      /* markK（信号标记位）之后才形成的反向笔才作数 —— 买点前的高位回撤笔
         低点也可能高于入场价，但那是几个月前的结构，不是本单的跟踪位。
         2.5.1：markK 缺失时不再放行全部笔。老记录没有这个字段，放行等于把信号前
         几个月的历史结构吸成动盈（002491 实测动盈取到 9 月高点 23.31，条件单算出
         23.17，而现价 12.13 —— 建卡即"已触发"，此后永远静默）。
         没有标记位就不给动盈，宁可不显示，也不给错的。 */
      var after = (markK != null && b.startK != null && b.startK >= markK);
      if (b.dir < 0 && after && b.low > entry) trailLow = (trailLow == null) ? b.low : Math.max(trailLow, b.low);
      if (b.dir > 0 && after && b.high < entry) trailHigh = (trailHigh == null) ? b.high : Math.min(trailHigh, b.high);
    }
    var targetHigh = null, targetLow = null;
    for (var j = bis.length - 1; j >= 0; j--) {              // 从最新往回找第一根反向已完成笔
      var bb = bis[j];
      if (long && bb.dir < 0) {
        if (last < bb.high) targetHigh = bb.high;            // 已收在其上 → 上方无参照
        break;
      }
      if (!long && bb.dir > 0) {
        if (last > bb.low) targetLow = bb.low;
        break;
      }
    }
    return { trailLow: trailLow, trailHigh: trailHigh, targetHigh: targetHigh, targetLow: targetLow };
  }

  /**
   * 从单只标的的分析结果里挑「正在形成」的那个信号。
   * 判据：信号成立位 readyK 距最后一根 K 的滞后 <= maxLag，取其中最新的一个。
   * readyK 是以前做可得性审计时引入的字段，用它判定可以避免“信号还没成立就画出来”。
   * 同时组装 refs（作战卡用）：两类失效位 + 目标位 + 动盈 + 最新收盘 —— 全部来自
   * 已定型结构，无未来函数。
   *   stopBuy  做多失效位：跌破即错 —— 最近一个「买点」的失效基准
   *   stopSell 做空失效位：升破即错 —— 最近一个「卖点」的失效基准
   *   trailLow/trailHigh 动盈（移动止盈）：信号**之后**才形成的反向笔里，
   *       优于入场价的那个极值 —— 多头取 max（只上移不下移）、空头取 min。
   *       信号刚出时通常还没有 → null（那时它贴着失效位甚至更低，画出来只会误导）
   *   targetHigh/targetLow 目标位：上方（下方）最近的已完成笔极值，须在有利方向
   *       上（多头在现价之上、空头在现价之下）；已创新高/新低时 null
   *
   * 1.7.0 修正：1.6.0 把一/二类的 stopBuy 与 stopSell 写成同一个数字（都取
   * 当前这一个信号的引用极值），于是「看多/看空」给出的是同一张图 —— 那既不符
   * 合缠论（买点锚一买低点、卖点锚一卖高点，本就是两个结构），也让两个方向按钮
   * 失去意义。现在多空各按自己的结构取，取不到就是 null（不编造数字）。
   */
  function pickSignal(klines, res, opts) {
    opts = opts || {};
    var pts = (res && res.points) || [];
    if (!pts.length || !klines || !klines.length) return null;
    var maxLag = opts.maxLag == null ? 10 : opts.maxLag;
    var lastK = klines.length - 1, best = null, bestKey = -1;
    pts.forEach(function (p) {
      var rk = (p.readyK == null ? p._k : p.readyK);
      if (rk > lastK || lastK - rk > maxLag) return;   // 太旧 or 数据还没走到
      /* 1.9.0：同一根 K 上多类信号并列时三类优先 —— 回测（26 只 ETF 日线全历史）
         三买是唯一有统计优势的信号（10d +0.76%，t=2.54），一/二买无可测优势 */
      if (rk > bestKey ||
          (rk === bestKey && p.level === 3 && best && best.level !== 3)) {
        bestKey = rk; best = p;
      }
    });
    if (!best) return null;
    var k = klines[best._k] || null;

    /* —— 失效位：多空各按自己的结构求（1.7.0）—— */
    var pBuy = lastPointOf(pts, 1), pSell = lastPointOf(pts, -1);
    var stopBuy = pBuy ? anchorOf(pBuy) : null;
    var stopSell = pSell ? anchorOf(pSell) : null;

    /* —— 动盈 + 目标（1.8.0 起走 refsFor：与跟踪推进同一套算法，口径不漂移）—— */
    var entry = klines[lastK].c;
    var rr = refsFor(klines, res, best.type > 0 ? 1 : -1, entry, best._k);

    return {
      level: best.level, type: best.type, note: best.note,
      readyK: best.readyK, markK: best._k, price: best.price,
      confirmed: !!best.confirmed,
      lag: lastK - (best.readyK == null ? best._k : best.readyK),
      t: k ? (k.t || '') : '',
      ratio: (best.extra && best.extra.ratio != null) ? best.extra.ratio : null,
      refs: {
        stopBuy: stopBuy != null ? stopBuy : null,
        stopSell: stopSell != null ? stopSell : null,
        trailLow: rr.trailLow, trailHigh: rr.trailHigh,
        targetHigh: rr.targetHigh, targetLow: rr.targetLow,
        lastClose: entry,
        /* 方向来自信号本身（买点=多、卖点=空）。1.7.0 起不再让用户反着选，
           但把方向记下来，作战卡/徽标/盯梢都读它 */
        dir: best.type > 0 ? 1 : -1
      }
    };
  }

  /* --------------------------------------------------------------------------
   * 回抽候选（2.2.0）：三买 / 二买 / 三卖 / 二卖「正在酝酿」的状态
   *
   * 和 pickSignal 的分界：
   *   pickSignal 只认**已经成立**的买卖点 —— 回抽笔走完、低点已被分型确认；
   *   本函数认的是**回抽进行中** —— 最后一笔还是突破笔/反弹笔，价格已从笔终点
   *   回撤，作废线还没破。
   *
   * 为什么需要：三买的定义就是「回抽不入中枢」。等信号 = 等回抽笔走完，那时价格
   * 已离 ZG 中位 4.15%（26 只 ETF、722 个三买样本），手册那句「回抽区挂 2 档限价」
   * 实操上根本来不及。候选态给的是**结构价**（实时可判，不含任何预测）：
   * 作废线 + 两档挂单参考，让限价单有机会挂进去。
   *
   * 它**不预测信号**：笔没走完，信号在定义上就不成立。它只是把「要么止跌成型、
   * 要么破线作废」这个分叉提前摆出来 —— 两条路都不需要猜。
   *
   * 一买 / 一卖不在此列：背驰是整笔的 MACD 面积（路径积分），回抽途中算不准，
   * 硬算就是编数字。
   *
   * 判据（买点方向；卖点对称）：
   *   最后一笔是向上的（突破笔 / 一买后的反弹笔），价格已从它的高点回撤 ≥ minRetr，
   *   且现价仍在作废线之上：
   *     三类 → 中枢的 endPart 就是这最后一笔，作废线 = ZG
   *     二类 → 一买之后的第一根反弹笔就是这最后一笔，作废线 = 一买低点
   *   回抽笔一旦成笔（底分型确认），候选就变成真正的信号，由 pickSignal 接管。
   *
   * @returns [{ level, type, dir, invalid, invalidRule, refs:[近档, 远档],
   *             retr, startK, endK }]，三类优先，最多两条。
   * ------------------------------------------------------------------------ */
  function candidates(klines, res, opts) {
    opts = opts || {};
    var out = [];
    var ks = klines || [];
    var bis = (res && res.bis) || [];
    var zss = (res && res.zhongshus) || [];
    var pts = (res && res.points) || [];
    var o = (res && res.opts) || {};
    if (!ks.length || bis.length < 3) return out;
    /* 中枢/买卖点若来自线段，endPart 与 bis 的索引口径不同 —— 不做，宁可没有 */
    if (o.zsSource === 'seg' || o.pointsOnSegs) return out;

    var lastIdx = bis.length - 1;
    var last = bis[lastIdx];
    var close = ks[ks.length - 1].c;
    if (!(close > 0) || !(last && last.endPrice > 0)) return out;

    /* 必须已经从笔终点回撤，否则是还在往外走，谈不上「回抽中」 */
    var retr = last.dir > 0
      ? (last.endPrice - close) / last.endPrice
      : (close - last.endPrice) / last.endPrice;
    if (!(retr >= (opts.minRetr == null ? 0.005 : opts.minRetr))) return out;

    var type = last.dir > 0 ? 1 : -1;          // 回撤方向的反向 = 候选的买卖方向
    var near = opts.nearPct == null ? 0.02 : opts.nearPct;
    var far = opts.farPct == null ? 0.03 : opts.farPct;

    function mk(level, invalid, rule) {
      var s = type > 0 ? 1 : -1;               // 买点在作废线上方挂，卖点在下方
      return {
        level: level, type: type, dir: s,
        invalid: invalid, invalidRule: rule,
        refs: [invalid * (1 + s * near), invalid * (1 + s * far)],
        retr: retr, startK: last.startK, endK: ks.length - 1
      };
    }

    /* —— 三类：中枢的离开笔就是这最后一笔 —— */
    for (var z = zss.length - 1; z >= 0; z--) {
      if (zss[z].endPart !== lastIdx) continue;
      if (type > 0 && close > zss[z].ZG) out.push(mk(3, zss[z].ZG, '中枢上沿 ZG'));
      else if (type < 0 && close < zss[z].ZD) out.push(mk(3, zss[z].ZD, '中枢下沿 ZD'));
      break;
    }

    /* —— 二类：一买之后的第一根反弹笔就是这最后一笔 —— */
    var d = null;
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i];
      if (p.level !== 1) continue;
      if (type > 0 ? !(p.type > 0) : !(p.type < 0)) continue;
      if (!d || p._k > d._k) d = p;
    }
    if (d) {
      var refIdx = -1;
      for (var j = 0; j < bis.length; j++) { if (bis[j].endK >= d._k) { refIdx = j; break; } }
      if (refIdx >= 0 && refIdx + 1 === lastIdx) {
        if (type > 0 && close > d.price) out.push(mk(2, d.price, '一买低点'));
        else if (type < 0 && close < d.price) out.push(mk(2, d.price, '一卖高点'));
      }
    }

    return out;
  }

  function defaultFetcher() {
    if (g.CLDataSource && g.CLDataSource.getKlines) return g.CLDataSource.getKlines;
    if (g.CLMarket && g.CLMarket.fetchKline) return g.CLMarket.fetchKline;
    return null;
  }

  /**
   * 批量扫描
   * @param codes 6 位代码数组
   * @param opts  {period, limit, adjust, params, concurrency, maxLag, freshMs, force,
   *               fetcher, analyze, onResult(code, sig), onProgress(done, total, skipped)}
   * @returns {Promise<{[code]: object|null}>} 无信号为 null
   */
  function scan(codes, opts) {
    opts = opts || {};
    var period = opts.period || 'daily';
    var limit = opts.limit || 200;
    var adjust = opts.adjust == null ? 1 : opts.adjust;
    var params = opts.params || {};
    var maxLag = opts.maxLag == null ? 10 : opts.maxLag;
    var freshMs = opts.freshMs == null ? 30 * 60 * 1000 : opts.freshMs;
    var conc = Math.max(1, opts.concurrency || 3);
    var fetcher = opts.fetcher || defaultFetcher();
    var analyze = opts.analyze || (g.ChanEngine && g.ChanEngine.analyze);
    if (!fetcher) return Promise.reject(new Error('没有可用的取数器'));
    if (!analyze) return Promise.reject(new Error('没有可用的缠论引擎'));

    return load().then(function (cached) {
      var items = cached.items || {};
      var now = Date.now();
      var list = (codes || []).map(String).filter(function (c) { return /^\d{6}$/.test(c); });
      var todo = opts.force ? list.slice() : list.filter(function (c) {
        var it = items[keyOf(period, c)];
        return !it || !it.ts || (now - it.ts) > freshMs;
      });
      var skipped = list.length - todo.length;
      opts.onProgress && opts.onProgress(0, todo.length, skipped);

      var idx = 0, done = 0;
      function worker() {
        if (idx >= todo.length) return Promise.resolve();
        var code = todo[idx++];
        return Promise.resolve()
          .then(function () { return fetcher(code, period, limit, adjust); })
          .then(function (data) {
            var klines = (data && data.klines) || [];
            var res = analyze(klines, params);
            var sig = pickSignal(klines, res, { maxLag: maxLag });
            if (sig) { sig.ts = Date.now(); sig.period = period; sig.limit = limit; }
            items[keyOf(period, code)] = sig || { none: true, ts: Date.now(), period: period };   // none=扫过且无信号，占位让 freshMs 生效
            opts.onResult && opts.onResult(code, items[keyOf(period, code)]);
          })
          .catch(function () {
            items[keyOf(period, code)] = items[keyOf(period, code)] || null;   // 失败保留旧值，下次还能扫
            opts.onResult && opts.onResult(code, items[keyOf(period, code)]);
          })
          .then(function () {
            done++;
            opts.onProgress && opts.onProgress(done, todo.length, skipped);
            return worker();
          });
      }

      var pool = [];
      for (var i = 0; i < conc; i++) pool.push(worker());
      return Promise.all(pool).then(function () {
        var out = {};
        list.forEach(function (c) { out[c] = items[keyOf(period, c)] || null; });
        save({ meta: { at: now, period: period, limit: limit, adjust: adjust, maxLag: maxLag }, items: items });
        return out;
      });
    });
  }

  /**
   * 时间串归一化（2.6.1）：'2026-11-20 10:00' / '2026-11-20T10:00:00' / '202611201000'
   * 都归成 'YYYYMMDDHHMM'，日线（只有日期）补 '0000'。
   * 为什么需要：换数据源或换复权方式后同一个时刻的写法会变（东财不带秒、新浪带秒），
   * 原先按原串精确比对会失配，掉到「只比日期」的兜底分支 —— 30m 一天 8 根，
   * 落到当天最后一根会让 bars 少算最多 7 根（并且每天都少算，看起来像「根数不走」）。
   */
  function tkey(t) {
    var d = String(t == null ? '' : t).replace(/[^0-9]/g, '');
    if (d.length < 8) return '';
    return d.slice(0, 8) + (d.length >= 12 ? d.slice(8, 12) : '0000');
  }
  function dayKey(t) { var k = tkey(t); return k ? k.slice(0, 8) : ''; }

  /**
   * 时间戳 → 当前窗口里的下标（2.6.0）。
   *
   * 为什么需要：markK / startK 都是**建卡那一刻的数组下标**，而追踪推进用的窗口
   * 恒定 TRACK_LIMIT（800）根、随时间往后滑。窗口滑 1 根，同一个下标指向的 K 线
   * 就往回退 1 根 —— 30m 实测（26 只 ETF、263 个建卡点）：
   *   · bars = ks.length - 1 - startK **100% 冻在建卡日的那个数**（时间单永不到期）
   *   · markK 漂到窗口末尾，refsFor 的「信号之后的笔」过滤条件变成「几乎无笔」
   *     → 动盈变 null、条件单退回失效位（动盈静默失效）
   * 所以推进时必须用**时间戳**重新定位，下标只当建卡时的存档。
   *
   * 匹配顺序：归一化后完全一致 → 同一天（前 8 位）→ -1（调用方自行退回旧下标）。
   */
  function idxOfT(klines, t) {
    if (!klines || !klines.length) return -1;
    var k0 = tkey(t);
    if (!k0) return -1;
    var i;
    for (i = klines.length - 1; i >= 0; i--) {
      if (klines[i] && tkey(klines[i].t) === k0) return i;
    }
    /* 只剩「只给了日期」的情形才退到当天最后一根（日线 markT 对分钟 K 之类）。
       分钟级对分钟级**不许**这么退：那会把 10:00 的信号按到 15:00 上，
       bars 每天少算几根，看着像「根数不走」。找不到就交给调用方退回存档下标。 */
    if (k0.slice(8) === '0000') {
      var d0 = k0.slice(0, 8);
      for (i = klines.length - 1; i >= 0; i--) {
        if (klines[i] && tkey(klines[i].t).slice(0, 8) === d0) return i;
      }
    }
    return -1;
  }

  /**
   * 推进用的锚点下标（2.6.0）：优先按时间戳定位，定位不到再退回存档下标。
   * 调用方是 app 的 advanceTrackState —— 它要的是「信号那根在这一份窗口里排第几」。
   *   · markT 命中 → 返回该下标（正确解）
   *   · markT 早于窗口第一根（持有超过 TRACK_LIMIT 根）→ 返回 0，窗口内全在信号之后
   *   · 老记录没 markT / 定位失败 → 返回存档 markK（宁可什么都不给，也不给错的）
   */
  function resolveMarkK(klines, markT, markK) {
    if (!klines || !klines.length) return markK == null ? null : markK;
    if (markT) {
      var at = idxOfT(klines, markT);
      if (at >= 0) return at;
      var head = dayKey((klines[0] || {}).t), mt = dayKey(markT);
      if (head && mt && head > mt) return 0;
    }
    return markK == null ? null : markK;
  }

  g.CLScanner = {
    KEY: KEY, load: load, loadFor: loadFor, save: save, clear: clear,
    scan: scan, pickSignal: pickSignal, candidates: candidates, refsFor: refsFor,
    anchorOf: anchorOf, lastPointOf: lastPointOf,   // 供单测/调试直接验证失效位规则
    idxOfT: idxOfT, resolveMarkK: resolveMarkK      // 2.6.0：滑动窗口下按时间戳重新定位
  };
})(typeof self !== 'undefined' ? self : this);
