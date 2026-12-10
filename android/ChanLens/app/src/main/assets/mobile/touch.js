/* ==========================================================================
 * touch.js —— 给自绘 K 线补上触摸手势
 *
 * 原插件只绑了 wheel / mousedown / mousemove（纯鼠标），手机上完全没法操作。
 * 这里不改动 renderer.js，只用事件委托在画布上接管触摸：
 *
 *   单指拖动   -> 平移 + 十字光标（拖完能直接读数）
 *   双指捏合   -> 缩放（锚点取两指中点）
 *   单击       -> 在落点显示/收起十字光标
 *   双击       -> 以落点为锚放大一档（单指也能放大）；放大后单击即可收光标
 *
 * 1.5.1 曾去掉「双击 = 全览」（误触率高，且会把拉好的区间弹回去）。1.5.8
 * 按用户要求加回双击，但语义换成放大：只会看得更细，就算误触也不破坏
 * 当前区间。间隔阈值取 260ms —— 比系统默认双击（300ms）稍短，正常两次
 * 独立轻点（间隔通常 >400ms）不会误触。
 *
 * 缩放/平移一律优先走 view.options.onZoom / onPan，
 * 这样即便以后改回多图同屏，联动逻辑也照旧生效。
 * ========================================================================== */
(function () {
  'use strict';

  var cur = null;          // 当前手势作用的 canvas
  var mode = null;         // 'pan' | 'pinch'
  var lastX = 0, lastY = 0, lastDist = 0;
  var startX = 0, startY = 0;
  var moved = 0;

  var TAP_SLOP = 10;       // 位移小于此值视为点击
  var LONG_MS = 420;       // 按住不动这么久 = 长按（放/撤标记线）
  var DBL_MS = 260;        // 两次轻点间隔 ≤ 此值算双击（放大）
  var DBL_ZOOM = 0.6;      // 双击放大一档（factor<1 是放大，约 1.7 倍）
  var DBL_SLOP = 48;       // 两次落点距离小于此才算双击（这边点一下那边点一下不算）

  var longTimer = null;
  var longFired = false;
  var lastTap = null;      // 上一次 tap：{at, x, y, canvas}
  var crossBeforeTap = null; // 第一次 tap 之前的光标状态（双击时撤销用）

  function cancelLongPress() {
    if (longTimer) { clearTimeout(longTimer); longTimer = null; }
  }

  /** 单指按住不动 -> 在该位置放标记线；再在线上长按一次即撤销 */
  function startLongPress(canvas, x) {
    cancelLongPress();
    longTimer = setTimeout(function () {
      longTimer = null;
      if (mode !== 'pan' || moved >= TAP_SLOP || cur !== canvas) return;
      longFired = true;
      if (window.CLMobile && window.CLMobile.markAt) {
        window.CLMobile.markAt(x, canvas.__clv);
      }
    }, LONG_MS);
  }

  function canvasOf(el) {
    var c = el && el.closest ? el.closest('canvas.cl-chart') : null;
    return (c && c.__clv) ? c : null;
  }

  function plotW(v) {
    var L = v.layout();
    return Math.max(1, L.right - L.left);
  }

  function localX(canvas, clientX) {
    var r = canvas.getBoundingClientRect();
    return clientX - r.left;
  }

  function localY(canvas, clientY) {
    var r = canvas.getBoundingClientRect();
    return clientY - r.top;
  }

  function pinchDist(t) {
    var dx = t[0].clientX - t[1].clientX;
    var dy = t[0].clientY - t[1].clientY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  function clamp01(v) { return v < 0 ? 0 : (v > 1 ? 1 : v); }

  function zoom(v, factor, pxRatio) {
    if (v.options && v.options.onZoom) v.options.onZoom({ factor: factor, pxRatio: pxRatio });
    else { v.zoomBy(factor, pxRatio); v.draw(); }
  }

  function pan(v, dFrac) {
    if (v.options && v.options.onPan) v.options.onPan({ dFrac: dFrac });
    else { v.panBy(dFrac); v.draw(); }
  }

  function onStart(e) {
    var c = canvasOf(e.target);
    if (!c) return;
    cur = c;
    moved = 0;

    if (e.touches.length === 1) {
      mode = 'pan';
      lastX = localX(c, e.touches[0].clientX);
      lastY = localY(c, e.touches[0].clientY);
      startX = lastX; startY = lastY;
      longFired = false;
      startLongPress(c, lastX);
    } else if (e.touches.length >= 2) {
      cancelLongPress();                   // 双指是缩放，不是长按
      lastTap = null;                      // 中间插了捏合，之前的 tap 不再参与双击
      mode = 'pinch';
      lastDist = pinchDist(e.touches);
    }
    e.preventDefault();
  }

  function onMove(e) {
    if (!cur || !mode) return;
    var v = cur.__clv;
    if (!v || !v.klines) return;

    if (mode === 'pan' && e.touches.length === 1) {
      var x = localX(cur, e.touches[0].clientX);
      var y = localY(cur, e.touches[0].clientY);
      var dx = x - lastX;
      // 位移取「离按下点的最大偏离」而不是逐帧累加：手指在原处微抖（来回 ±3px）
      // 累加几次就过阈值，长按会被判成平移 —— 真机上表现为"长按放不出标记"。
      // 而真正的拖动是单向的，取最大值一样能立刻识别出来。
      moved = Math.max(moved, Math.abs(x - startX) + Math.abs(y - startY));
      lastX = x; lastY = y;
      if (moved >= TAP_SLOP) cancelLongPress();     // 动了就是平移，不认长按

      v.cross = { x: x, y: y };              // 拖动时同步显示十字光标读数
      pan(v, dx / plotW(v));
      return;
    }

    if (mode === 'pinch' && e.touches.length >= 2) {
      var d = pinchDist(e.touches);
      if (lastDist > 0 && d > 0) {
        var factor = lastDist / d;           // 两指张开 d 变大 -> factor<1 -> 放大
        var mx = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        var px = localX(cur, mx);
        var L = v.layout();
        zoom(v, factor, clamp01((px - L.left) / Math.max(1, L.right - L.left)));
      }
      lastDist = d;
    }
    e.preventDefault();
  }

  /** 手势结束的状态清理（双指松开一根要无缝切回单指平移） */
  function finish(e) {
    if (e.touches.length === 0) {
      mode = null; cur = null; lastDist = 0;
    } else if (e.touches.length === 1 && cur) {
      mode = 'pan';
      lastX = localX(cur, e.touches[0].clientX);
      lastY = localY(cur, e.touches[0].clientY);
      startX = lastX; startY = lastY;
      lastDist = 0;
    }
  }

  function onEnd(e) {
    cancelLongPress();
    if (!cur) return;
    var v = cur.__clv;

    if (longFired) {
      longFired = false;
      lastTap = null;                      // 长按打断 tap 节奏，不参与双击
    } else if (mode === 'pan' && moved < TAP_SLOP && v) {
      var t = e.changedTouches && e.changedTouches[0];
      if (t) {
        var x = localX(cur, t.clientX), y = localY(cur, t.clientY);
        var now = Date.now();
        // 1.8.1：左上角追踪摘要是个「按钮」——点它直接开作战卡，
        // 优先于取点和切光标（摘要区域小，点它就是想看计划）
        var nr = v._noteRect;
        if (nr && v.options && v.options.onNoteTap &&
            x >= nr.x && x <= nr.x + nr.w && y >= nr.y && y <= nr.y + nr.h) {
          v.options.onNoteTap();
          finish(e);
          return;
        }
        // 取点模式：这一下决定标记落在哪。吃掉它，别再当成切光标的普通 tap
        if (window.CLMobile && window.CLMobile.tapMark &&
            window.CLMobile.tapMark(x, y, v)) {
          finish(e);
          return;
        }
        var isDbl = lastTap && lastTap.canvas === cur &&
                    now - lastTap.at <= DBL_MS &&
                    Math.abs(x - lastTap.x) + Math.abs(y - lastTap.y) < DBL_SLOP;
        if (isDbl) {
          // 双击 = 以落点为锚放大一档；顺手把第一次 tap 切出的光标恢复原状，
          // 别让「想放大」留下一个光标。zoomBy 内部有 min/maxSpan 兜底。
          var L = v.layout();
          zoom(v, DBL_ZOOM, clamp01((x - L.left) / Math.max(1, L.right - L.left)));
          v.cross = crossBeforeTap;
          v.draw();
          lastTap = null;
          crossBeforeTap = null;
        } else {
          crossBeforeTap = v.cross;        // 记住本次 tap 前的状态，双击时好撤销
          if (v.cross) v.cross = null;     // 再点一次收起光标
          else v.cross = { x: x, y: y };
          v.draw();
          lastTap = { at: now, x: x, y: y, canvas: cur };
        }
      }
    } else {
      lastTap = null;                      // 拖动/捏合等真实手势打断双击
    }

    finish(e);
  }

  var opt = { passive: false };
  document.addEventListener('touchstart', onStart, opt);
  document.addEventListener('touchmove', onMove, opt);
  document.addEventListener('touchend', onEnd, opt);
  document.addEventListener('touchcancel', onEnd, opt);

  if (window.CLLog) window.CLLog('touch.js 就绪');
})();
