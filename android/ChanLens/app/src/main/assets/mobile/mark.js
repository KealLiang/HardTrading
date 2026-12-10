/* ==========================================================================
 * mark.js —— 跨周期标记线
 *
 * 手机竖屏只能看一张图，多级别对比靠切周期。但每次切周期窗口都会重算，
 * 「刚才那个低点」在哪就找不到了。
 *
 * 这里记的是**时间戳**而不是 K 线索引：切到别的周期后，用时间戳重新定位到
 * 最近的一根 K 线，标记就自动跟过去了。日线上的某天切到 30 分钟线会落在
 * 当天第一根，切到周线会落在那一周 —— 正是多级别对照想要的效果。
 *
 * 加载位置在 patch.js 之后、app.js 之前：
 *   patch.js 已经包过一层 view.draw（负责算画布高度），本文件再包一层，
 *   于是补画发生在原图绘制完成之后，不会盖住也不被清掉。
 *
 * 手势入口在 touch.js（长按），本文件只负责「放在哪、怎么画、怎么存」。
 * ========================================================================== */
(function () {
  'use strict';

  var M = window.CLMobile || (window.CLMobile = {});
  var STORE_KEY = 'chanlens.mark.v1';
  var COLOR = '#f0a020';

  var markT = null;          // 标记的时间戳(ms)；null = 没有标记
  var loaded = false;

  /* ------------------------------------------------------------ 持久化 */
  function load() {
    try {
      chrome.storage.local.get(STORE_KEY, function (box) {
        var v = box && box[STORE_KEY];
        if (v && typeof v.t === 'number' && isFinite(v.t)) {
          markT = v.t;
          loaded = true;
          redrawAll();
        }
      });
    } catch (e) { /* 预览环境无桥 */ }
  }

  function save() {
    try {
      var box = {};
      box[STORE_KEY] = markT == null ? null : { t: markT };
      chrome.storage.local.set(box);
    } catch (e) { /* 忽略 */ }
  }

  /* -------------------------------------------------------- 时间戳定位 */
  /** 二分找最接近时间戳的 K 线索引 */
  function nearestIndex(klines, t) {
    var lo = 0, hi = klines.length - 1;
    if (!klines.length) return -1;
    if (t <= klines[0]._t) return 0;
    if (t >= klines[hi]._t) return hi;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (klines[mid]._t < t) lo = mid + 1; else hi = mid;
    }
    // lo 是第一个 >= t 的；和 lo-1 比谁更近
    var a = klines[lo], b = klines[lo - 1] || a;
    return (Math.abs(a._t - t) <= Math.abs(t - b._t)) ? lo : lo - 1;
  }

  function fmtTime(t) {
    var d = new Date(t);
    var mm = d.getMonth() + 1, dd = d.getDate();
    var hh = d.getHours(), mi = d.getMinutes();
    // 日线/周线/月线的时间戳都落在零点，分钟级才有时分
    if (hh === 0 && mi === 0) return mm + '/' + dd;
    return mm + '/' + dd + ' ' + (hh < 10 ? '0' : '') + hh + ':' + (mi < 10 ? '0' : '') + mi;
  }

  /* ------------------------------------------------------------ 绘制 */
  function paint(view) {
    if (markT == null) return;
    var ks = view.klines;
    if (!ks || !ks.length) return;
    var r = view._range;
    if (!r) return;

    var idx = nearestIndex(ks, markT);
    if (idx < 0 || idx < r.i0 || idx > r.i1) return;   // 不在当前可视窗口内

    var L = view.layout();
    var x = Math.round(view.x(idx)) + 0.5;
    if (x < L.left - 1 || x > L.right + 1) return;

    var ctx = view.ctx;
    var dpr = window.devicePixelRatio || 1;

    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);           // 和 renderer 一致的 CSS 像素坐标
    ctx.beginPath();
    ctx.setLineDash([5, 4]);
    ctx.strokeStyle = COLOR;
    ctx.lineWidth = 1;
    ctx.moveTo(x, L.priceTop - 2);
    ctx.lineTo(x, L.h - 12);
    ctx.stroke();
    ctx.setLineDash([]);

    // 顶部小标签，切周期后一眼能看出标的是哪一天
    var text = fmtTime(ks[idx]._t);
    ctx.font = '10px -apple-system, "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.textBaseline = 'middle';
    var tw = ctx.measureText(text).width;
    var bw = tw + 10, bh = 14;
    var bx = Math.min(L.right - bw, Math.max(L.left, x - bw / 2));
    var by = L.priceTop - 2;

    ctx.fillStyle = COLOR;
    ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = '#1a1205';
    ctx.fillText(text, bx + 5, by + bh / 2 + 0.5);
    ctx.restore();
  }

  /** 标记线在哪个位置（返回可视区内的 x，没有则 -1） */
  function markX(view) {
    if (markT == null || !view || !view.klines) return -1;
    var r = view._range;
    if (!r) return -1;
    var idx = nearestIndex(view.klines, markT);
    if (idx < r.i0 || idx > r.i1) return -1;
    return view.x(idx);
  }

  function redrawAll() {
    if (M.allViews) M.allViews().forEach(function (v) { v.draw(); });
  }

  /** UI 侧（fullscreen.js 的按钮）跟着状态变，由它注册 */
  function notify() {
    try { if (typeof M.onMarkChange === 'function') M.onMarkChange(); } catch (e) {}
  }

  /** indexAt 只 clamp 到全数组，点在图外（价格轴区）会落到窗口外，标记就画不出来 */
  function clampToWindow(v, idx) {
    var r = v._range;
    if (!r) return idx;
    return Math.max(r.i0, Math.min(r.i1, idx));
  }

  /** 当前唯一那张图（单图模式）。找不到就返回 null。 */
  function activeView(view) {
    if (view) return view;
    if (!M.allViews) return null;
    var vs = M.allViews();
    return vs.length ? vs[0] : null;
  }

  /** 走 view 的联动回调（多图同屏时才会有），单图退回自己 pan + draw */
  function pan(v, dFrac) {
    if (v.options && v.options.onPan) v.options.onPan({ dFrac: dFrac });
    else { v.panBy(dFrac); v.draw(); }
  }

  /** 标记时间是否落在当前可视窗口内 */
  function inWindow(v, t) {
    var w = v.window;
    return !!w && t >= w.t0 && t <= w.t1;
  }

  /* ------------------------------------------------------------ 对外 */
  /** 在画布 x 位置放/移动标记线；已经在这附近就取消（再长按一次即撤销） */
  M.markAt = function (px, view) {
    if (!view || !view.klines || !view.klines.length) return;
    var near = markX(view);
    if (near >= 0 && Math.abs(near - px) < 18) {
      M.clearMark();
      if (M.toast) M.toast('已清除标记');
      return;
    }
    var idx = clampToWindow(view, view.indexAt(px));
    var k = view.klines[idx];
    if (!k) return;
    markT = k._t;
    save();
    view.draw();
    if (M.toast) M.toast('标记 ' + fmtTime(markT) + '（切周期保留）');
    notify();
  };

  /* -------------------------------------------------------- 取点模式
   *
   * 「标记」按钮不能自己替用户选位置 —— 在可视区正中放一条，用户要的却是
   * 他手指点的那根。所以按钮只负责**进入待放置状态**，真正的落点由接下来
   * 点在画布上的那一下决定（touch.js 接到 tap 后回调 M.tapMark）。
   */
  var armed = false;
  var armTimer = null;
  var ARM_MS = 12000;                 // 放着不管，12 秒后自动退出
  var tip = null;

  function clearArmTimer() {
    if (armTimer) { clearTimeout(armTimer); armTimer = null; }
  }

  function showTip(v) {
    if (v && !tip) {
      tip = document.createElement('div');
      tip.className = 'cl-arm-tip';
      tip.textContent = '点图上的位置放标记';
      document.body.appendChild(tip);
    } else if (!v && tip) {
      if (tip.remove) tip.remove(); else if (tip.parentNode) tip.parentNode.removeChild(tip);
      tip = null;
    }
  }

  function restartArmTimer() {
    clearArmTimer();
    armTimer = setTimeout(function () { armTimer = null; M.armMark(false); }, ARM_MS);
  }

  /** 进入/退出待放置状态 */
  M.armMark = function (v) {
    v = v !== false;
    if (v === armed) { if (v) restartArmTimer(); return armed; }
    armed = v;
    document.body.classList.toggle('cl-armed', v);
    showTip(v);
    if (v) {
      if (M.toast) M.toast('点图上要标记的位置');
      restartArmTimer();
    } else {
      clearArmTimer();
    }
    notify();
    return armed;
  };

  M.toggleArmMark = function () { return M.armMark(!armed); };
  M.isMarkArmed = function () { return armed; };

  /**
   * 取点模式下点在画布上的那一下。
   * @return true 表示这次点击被吃掉了，touch.js 别再当普通 tap 处理
   */
  M.tapMark = function (px, py, view) {
    if (!armed) return false;
    M.armMark(false);
    var v = activeView(view);
    if (!v || !v.klines || !v.klines.length) return true;
    var idx = clampToWindow(v, v.indexAt(px));
    var k = v.klines[idx];
    if (!k) return true;
    markT = k._t;
    save();
    if (py != null) v.cross = { x: px, y: py };   // 光标跟着，一眼看出点的是不是那根
    redrawAll();
    if (M.toast) M.toast('已标记 ' + fmtTime(markT) + '（切级别自动跟随）');
    notify();
    return true;
  };

  /** 在可视区正中放标记（只作兜底 API，按钮已改成取点模式） */
  M.markCenter = function (view) {
    var v = activeView(view);
    if (!v || !v.klines || !v.klines.length) return false;
    var r = v._range;
    if (!r) return false;
    var idx = Math.round((r.i0 + r.i1) / 2);
    var k = v.klines[idx];
    if (!k) return false;
    markT = k._t;
    save();
    redrawAll();
    if (M.toast) M.toast('已标记 ' + fmtTime(markT) + '（切级别自动跟随）');
    notify();
    return true;
  };

  /**
   * 把窗口平移到标记处，让它落在正中。
   * 切周期后默认窗口停在最新一段，标记常常落在窗口外 —— 这时标记线画不出来
   * （paint 里 `idx < r.i0 || idx > r.i1` 直接 return），用户就会以为标记丢了。
   */
  M.gotoMark = function (view) {
    var v = activeView(view);
    if (!v || !v.klines || !v.klines.length) return false;
    if (markT == null) { if (M.toast) M.toast('还没有标记'); return false; }
    var span = v.window.t1 - v.window.t0;
    if (!(span > 0)) return false;
    pan(v, ((v.window.t0 + v.window.t1) / 2 - markT) / span);
    return true;
  };

  M.clearMark = function () {
    if (markT == null) return false;
    markT = null;
    save();
    redrawAll();
    if (M.toast) M.toast('已清除标记');
    notify();
    return true;
  };

  M.getMark = function () { return markT; };
  /** 标记线当前画在画布哪个 x（-1 = 没标记或不在窗口内），调试/测试用 */
  M.markX = function (view) {
    var v = activeView(view);
    return v ? markX(v) : -1;
  };
  M.hasMark = function () { return markT != null; };
  /** 给按钮用的简短文案：'5/28' / '5/28 14:30'；无标记返回空串 */
  M.markLabel = function () { return markT == null ? '' : fmtTime(markT); };
  M.isMarkNear = function (view, px) {
    var x = markX(view);
    return x >= 0 && Math.abs(x - px) < 18;
  };

  /* ------------------------------------------- 包一层视图创建（补画） */
  var _viewCreate = CLRenderer.create;
  CLRenderer.create = function (canvas, options) {
    var view = _viewCreate(canvas, options);
    if (!view.__clMarkPatched) {
      view.__clMarkPatched = true;
      var _draw = view.draw.bind(view);
      view.draw = function () {
        var r = _draw();          // 原图（含 patch.js 的高度自纠正）
        try { paint(view); } catch (e) { /* 绘制失败不影响主图 */ }
        return r;
      };
    }
    // 数据换了（切周期/切股票）之后要重画标记，视图自己会 draw，
    // 但 setData 不会触发 draw，这里补一刀
    if (!view.__clMarkDataSet) {
      view.__clMarkDataSet = true;
      var _setData = view.setData.bind(view);
      view.setData = function (payload) {
        var r = _setData(payload);
        setTimeout(function () {
          try {
            // 换数据后窗口会回到最新一段，标记常常被甩到窗口外，而 paint()
            // 对窗口外的标记直接 return —— 用户就会以为「标记丢了」。
            // 这里自动把窗口挪过去。这正是「换级别看同一个时间点」的核心，
            // 不做这一步，切完周期还得自己找半天。
            // __clKeepWindow：app.js 切 K 线形态时打的标记，窗口是用户正在看的
            // 那一段（同一段行情换个画法而已），别为了标记把它挪走。
            if (markT != null && !view.__clKeepWindow && !inWindow(view, markT)) {
              M.gotoMark(view);
            }
            view.draw();
          } catch (e) { /* 定位失败不影响主图 */ }
        }, 0);
        return r;
      };
    }
    return view;
  };

  load();
  if (window.CLLog) window.CLLog('mark.js 就绪');
})();
