/* ==========================================================================
 * 分类功能的移动端适配
 *
 * 插件里「移动标的 / 重命名分类 / 删除分类」这些操作全挂在 contextmenu
 * （右键）上，手机没有右键 —— 这里把「长按」映射成 contextmenu 事件。
 *
 * 为什么用合成事件而不是改 app.js：
 *   app.js 是同步过来的插件源码，改了下次 sync_web.py 就被覆盖。
 *   而 app.js 已经在 li / 分组头上绑好了 contextmenu 监听，
 *   我们只要在那个位置派发一个同类型的 MouseEvent，原逻辑原样跑。
 *
 * 长按 500ms 触发；期间移动超过 10px 视为滚动，取消。
 * ========================================================================== */
(function () {
  'use strict';

  var HOLD_MS = 500;
  var SLOP = 10;          // 超过这个位移就当滚动，不是长按
  var SWALLOW_MS = 600;   // 长按后吞掉 click 的时间窗

  function init() {
    var list = document.getElementById('watchlist');
    if (!list) return;

    var timer = null;
    var sx = 0, sy = 0, target = null;
    var swallowUntil = 0;

    function clear() {
      if (timer) { clearTimeout(timer); timer = null; }
      target = null;
    }

    list.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) { clear(); return; }
      var t = e.touches[0];
      sx = t.clientX; sy = t.clientY;
      target = e.target;
      var px = sx, py = sy;

      clearTimeout(timer);
      timer = setTimeout(function () {
        timer = null;
        if (!target) return;

        // 先给一点触觉反馈，再弹菜单（菜单是异步渲染的，震动先到更跟手）
        try { if (navigator.vibrate) navigator.vibrate(12); } catch (e) { /* 无权限就算了 */ }

        swallowUntil = Date.now() + SWALLOW_MS;
        target.dispatchEvent(new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: px,
          clientY: py
        }));
      }, HOLD_MS);
    }, { passive: true });

    list.addEventListener('touchmove', function (e) {
      if (!timer) return;
      var t = e.touches[0];
      if (Math.abs(t.clientX - sx) > SLOP || Math.abs(t.clientY - sy) > SLOP) clear();
    }, { passive: true });

    ['touchend', 'touchcancel'].forEach(function (type) {
      list.addEventListener(type, function () { if (timer) clear(); }, { passive: true });
    });

    // 手指抬起后浏览器会补一个 click —— 不拦的话会顺手把标的切走。
    // 用时间窗而不是布尔位，避免"长按后没产生 click"导致下一次正常点击被吞。
    list.addEventListener('click', function (e) {
      if (Date.now() >= swallowUntil) return;
      e.stopPropagation();
      e.preventDefault();
    }, true);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
