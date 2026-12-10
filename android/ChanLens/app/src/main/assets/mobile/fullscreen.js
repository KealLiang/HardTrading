/* ==========================================================================
 * fullscreen.js —— 全屏看图 + 标记线的可见操作入口
 *
 * 两件事，都来自真机反馈：
 *
 *   1. 标记线只有长按手势（420ms），没有任何可见入口，用户根本不知道有这功能。
 *      这里在图表右上角放一组悬浮按钮：标记 / 定位 / 删除。
 *      悬浮（position:fixed）而不是塞进顶栏 —— 顶栏横屏只有 38px 高、竖屏还要
 *      让位给搜索框，再塞按钮会挤爆；悬浮不占任何布局高度，全屏时依然可用。
 *
 *   2. 横屏控制区仍吃掉 105px / 345px 视口（30%）。全屏模式把顶栏和状态栏
 *      整个隐掉，面板头压缩成一行周期条，画布真正撑满。
 *      默认策略：**竖屏非全屏、横屏全屏**，但用户手动切过之后按方向记住偏好
 *      （横屏手动退出全屏，以后横屏就不再自动全屏；竖屏不受影响）。
 *
 * 加载位置在 ui.js 之后：需要 M.toast、M.redrawAll，还要包一层 mark.js 的
 * 三个入口来同步按钮状态。
 * ========================================================================== */
(function () {
  'use strict';

  var M = window.CLMobile || (window.CLMobile = {});
  var STORE_KEY = 'chanlens.fullscreen.v1';

  /* 竖屏默认不全屏（还要看自选/搜代码），横屏默认全屏（就是来看图的） */
  var DEFAULT = { portrait: false, landscape: true };
  var pref = { portrait: null, landscape: null };   // null = 没手动设过，走默认
  var on = false;
  var lastOrient = null;

  function orient() {
    return window.matchMedia
      ? (window.matchMedia('(orientation: landscape)').matches ? 'landscape' : 'portrait')
      : (window.innerHeight < window.innerWidth ? 'landscape' : 'portrait');
  }

  function wantFor(o) {
    var p = pref[o];
    return (p == null) ? DEFAULT[o] : p;
  }

  /* ------------------------------------------------------------ 持久化 */
  function load() {
    try {
      chrome.storage.local.get(STORE_KEY, function (box) {
        var v = box && box[STORE_KEY];
        if (!v) return;
        if (typeof v.portrait === 'boolean') pref.portrait = v.portrait;
        if (typeof v.landscape === 'boolean') pref.landscape = v.landscape;
        applyPref(true);
      });
    } catch (e) { /* 预览环境无桥 */ }
  }

  function save() {
    try {
      var box = {};
      box[STORE_KEY] = { portrait: pref.portrait, landscape: pref.landscape };
      chrome.storage.local.set(box);
    } catch (e) { /* 忽略 */ }
  }

  /* ------------------------------------------------------------ 全屏 */
  /**
   * @param v         目标状态
   * @param fromUser  是否用户手动触发（决定要不要写进偏好）
   */
  function setFull(v, fromUser) {
    v = !!v;
    if (v === on && document.body.classList.contains('cl-fullscreen') === v) {
      if (fromUser) { pref[orient()] = v; save(); }
      // 状态没变也要同步一次沉浸：上次若是横屏全屏退出的，系统栏还被藏着，
      // 这次竖屏启动要把它放回来
      applyImmersive();
      syncBtns();
      return;
    }
    on = v;
    document.body.classList.toggle('cl-fullscreen', v);

    if (fromUser) { pref[orient()] = v; save(); }

    applyImmersive();
    relayout();
    syncBtns();
  }

  /**
   * 布局变了要重新量画布高度。
   *
   * 这里不能用 requestAnimationFrame 单打独斗：rAF 只在"有渲染需求"时才跑，
   * 在某些时机（页面刚起来、通过远程调试驱动）会整帧不触发，结果就是顶栏明明
   * 隐藏了、`.cl-main` 已经变高，画布却还停在旧尺寸上 —— 看起来像"全屏没反应"。
   * 所以改成：强制同步重排 + 定时兜底，两条路都走。
   */
  function relayout() {
    var run = function () {
      try {
        void document.body.offsetHeight;      // 强制同步重排，再读尺寸才是新的
        if (M.redrawAll) M.redrawAll();
      } catch (e) { /* 重算失败不影响全屏本身 */ }
    };
    setTimeout(run, 60);
    if (window.requestAnimationFrame) {
      requestAnimationFrame(function () { requestAnimationFrame(run); });
    }
  }

  /**
   * 把沉浸状态同步给原生（隐藏系统状态栏/导航栏）。
   *
   * 不能只在 setFull 里调一次：Android 的沉浸模式在 Activity 失焦后会失效
   * （系统把系统栏放回来），从后台切回时必须重新隐藏，否则横屏一回来就白丢
   * 55px 高度。旋屏同理，有些 ROM 会把 insets 重置。
   */
  function applyImmersive() {
    var go = function () {
      try {
        if (window.CLAndroid && typeof window.CLAndroid.setImmersive === 'function') {
          window.CLAndroid.setImmersive(on);
        }
      } catch (e) { /* 低版本或桌面预览没有这个能力，应用内 CSS 全屏照样生效 */ }
    };
    go();
    // 冷启动时页面脚本可能跑在 Activity 窗口就绪之前，那一次 hide 会被丢掉，
    // 表现是"横屏启动了却没隐藏系统栏"（白丢 55px）。补一次。
    setTimeout(go, 400);
  }

  /** 按当前方向的偏好应用（旋屏、启动、偏好读回来时用） */
  function applyPref(initial) {
    var o = orient();
    var want = wantFor(o);
    if (initial || want !== on) setFull(want, false);
    else { applyImmersive(); relayout(); syncBtns(); }
  }

  /* ------------------------------------------------------------ 悬浮按钮 */
  var fab = null, btns = {};

  function mkBtn(key, text, title, cls) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'cl-fab-btn' + (cls ? ' ' + cls : '');
    b.textContent = text;
    b.title = title || '';
    b.dataset.k = key;
    btns[key] = b;
    return b;
  }

  function build() {
    if (fab) return;
    fab = document.createElement('div');
    fab.className = 'cl-fab';

    fab.appendChild(mkBtn('full', '全屏', '全屏看图（隐藏顶栏与状态栏）'));
    fab.appendChild(mkBtn('mark', '标记', '点一下，再点图上要标记的位置'));
    fab.appendChild(mkBtn('goto', '定位', '把标记平移到画面正中', 'cl-fab-btn-only'));
    fab.appendChild(mkBtn('del', '删除', '清除标记线', 'cl-fab-btn-only cl-fab-btn-danger'));

    fab.addEventListener('click', function (e) {
      var b = e.target && e.target.closest ? e.target.closest('.cl-fab-btn') : null;
      if (!b) return;
      e.stopPropagation();
      var k = b.dataset.k;
      if (k === 'full') setFull(!on, true);
      // 按钮不替用户选位置，只进入"待放置"，落点由接下来点在画布上的那一下决定
      else if (k === 'mark') { if (M.toggleArmMark) M.toggleArmMark(); else if (M.markCenter) M.markCenter(); }
      else if (k === 'goto') { if (M.gotoMark) M.gotoMark(); }
      else if (k === 'del') { if (M.clearMark) M.clearMark(); }
    });

    document.body.appendChild(fab);

    // mark.js 的几个入口跑完之后，按钮的显隐可能要变（有/无标记）
    ['markAt', 'markCenter', 'clearMark', 'tapMark'].forEach(function (name) {
      var orig = M[name];
      if (typeof orig !== 'function') return;
      M[name] = function () {
        var r = orig.apply(this, arguments);
        syncBtns();
        return r;
      };
    });
    // 取点模式进出（含 12 秒自动退出）时 mark.js 会回调这里
    M.onMarkChange = syncBtns;

    // quickbar.js（1.5.3）接管按钮组的可配置化：容器给它、显隐刷新给它回调
    M.fabEl = fab;
    M.syncFab = syncBtns;

    syncBtns();
  }

  /** quickbar 配置过滤：不在「右上角」配置里的按钮隐藏（1.5.3）。
   *  定位/删除是标记的附属钮，标记不在配置里时跟着一起藏。
   *  quickbar 尚未就绪时（quickHas 未定义）不过滤，保持默认全建。 */
  function applyQuick() {
    if (!M.quickHas) return;
    var q = M.quickHas;
    if (btns.full) btns.full.classList.toggle('cl-fab-btn-off', !q('fullscreen'));
    if (btns.mark) btns.mark.classList.toggle('cl-fab-btn-off', !q('mark'));
    var markOn = q('mark');
    if (btns.goto) btns.goto.classList.toggle('cl-fab-btn-off', !markOn);
    if (btns.del) btns.del.classList.toggle('cl-fab-btn-off', !markOn);
  }

  /** 有标记才显示「定位 / 删除」，没标记时只留「全屏 / 标记」 */
  function syncBtns() {
    if (!fab) return;
    var has = !!(M.hasMark && M.hasMark());
    var armed = !!(M.isMarkArmed && M.isMarkArmed());
    fab.classList.toggle('cl-fab-marked', has);
    if (btns.full) btns.full.textContent = on ? '退出' : '全屏';
    if (btns.mark) {
      btns.mark.textContent = armed ? '取消' : '标记';
      btns.mark.classList.toggle('cl-fab-btn-armed', armed);
    }
    if (btns.goto) btns.goto.title = has
      ? '把标记（' + (M.markLabel ? M.markLabel() : '') + '）平移到画面正中'
      : '还没有标记';
    applyQuick();
  }

  /* ------------------------------------------------------------ 旋屏 */
  function onResize() {
    var o = orient();
    if (o !== lastOrient) {
      lastOrient = o;
      // 转屏时回到该方向的偏好：用户在横屏手动退出过全屏，转回来就不再自动全屏
      applyPref(false);
    } else {
      syncBtns();
    }
  }

  function boot() {
    lastOrient = orient();
    build();
    applyPref(true);                       // 启动：按方向默认（横屏直接全屏）

    // 从后台切回来：Activity 失焦后系统会把系统栏放回来，这里重新隐藏一次
    var _onResume = M.onResume;
    M.onResume = function () {
      if (typeof _onResume === 'function') { try { _onResume(); } catch (e) {} }
      applyImmersive();
      if (on) relayout();
      syncBtns();
    };

    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', function () {
      setTimeout(onResize, 340);           // 等系统旋屏动画结束
    });
    if (window.CLLog) window.CLLog('fullscreen.js 就绪');
  }

  /* ------------------------------------------------------------ 对外 */
  M.setFullscreen = function (v) { setFull(!!v, true); };
  M.isFullscreen = function () { return on; };
  M.toggleFullscreen = function () { setFull(!on, true); };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function () { boot(); load(); });
  } else {
    boot(); load();
  }
})();
