/* ==========================================================================
 * names.js —— 自选股名称兜底补全
 *
 * 现象：真机上批量导入后，列表里只有代码没有名字，重启也还是没名字。
 *
 * 根因在 app.js 的 resolveMissingNames：它只在「启动」和「批量导入后」各跑
 * 一次，失败被 .catch 静默吞掉且永不重试，另外还有 slice(0, 40) 的上限。
 * PC 端网络稳、自选也少，所以从没暴露；手机上导一次 ETF 列表遇到网络抖动
 * 或超过 40 只，就会长期只剩代码。
 *
 * 这里不重写它的逻辑（也不必改插件源码），只在旁边补一个兜底：
 *   1. 扫列表，找出「名字仍是代码」的项
 *   2. 用加固过的 CLMarket.fetchName（超时 + 重试，见 patch.js）去补
 *   3. 补到后直接改**内存里的同一个对象** —— ChanLensApp.watchlist() 返回的是
 *      slice() 浅拷贝，元素仍是同一引用，所以列表重渲染时也会带上名字
 *   4. 顺手写回 storage，重启后不再丢
 * ========================================================================== */
(function () {
  'use strict';

  var M = window.CLMobile || (window.CLMobile = {});
  var WL_KEY = 'chanlens.watchlist.v1';
  var MAX_ROUNDS = 6;          // 定时兜底的轮数上限
  var ROUND_MS = 6000;
  var inflight = false;

  function hasNative() { return typeof window.CLAndroid !== 'undefined'; }

  /** 内存里的自选列表（浅拷贝，元素是同一对象引用） */
  function list() {
    try {
      if (window.ChanLensApp && typeof ChanLensApp.watchlist === 'function') {
        return ChanLensApp.watchlist() || [];
      }
    } catch (e) { /* ignore */ }
    return [];
  }

  function isMissing(w) { return w && w.code && (!w.name || w.name === w.code); }

  /** 把补到的名字画到列表项上（不动结构，只改那一个 span） */
  function paint(item) {
    var lis = document.querySelectorAll('#watchlist li');
    for (var i = 0; i < lis.length; i++) {
      var cd = lis[i].querySelector('.cd');
      if (!cd || cd.textContent !== item.code) continue;
      var nm = lis[i].querySelector('.nm');
      if (nm) nm.textContent = item.name;
      return true;
    }
    return false;
  }

  function persist() {
    try {
      var box = {};
      box[WL_KEY] = list();
      chrome.storage.local.set(box);
    } catch (e) { /* 忽略 */ }
  }

  /** 补一轮；返回本轮需要处理的条数 */
  function run() {
    var need = list().filter(isMissing);
    if (!need.length) return 0;

    need.forEach(function (item) {
      var code = item.code;
      Promise.resolve()
        .then(function () { return CLMarket.fetchName(code); })
        .then(function (q) {
          if (!q || !q.name) return;
          item.name = q.name;            // 内存里同一个对象
          paint(item);                   // 界面上立即生效
          persist();                     // 重启后也还在
          if (window.CLLog) window.CLLog('补全名称 ' + code + ' -> ' + q.name);
        })
        .catch(function (e) {
          if (window.CLLog) window.CLLog('补名失败 ' + code + ': ' + (e && e.message));
        });
    });
    return need.length;
  }

  /** 带节流的触发，避免导入时被 DOM 变化刷屏 */
  var timer = null;
  function schedule(delay) {
    if (inflight) return;
    clearTimeout(timer);
    timer = setTimeout(function () {
      inflight = true;
      var n = run();
      setTimeout(function () { inflight = false; }, 400);
      if (window.CLLog && n) window.CLLog('兜底补名：' + n + ' 项');
    }, delay == null ? 800 : delay);
  }

  function watchList() {
    var el = document.getElementById('watchlist');
    if (!el || !window.MutationObserver) return;
    new MutationObserver(function () { schedule(600); })
      .observe(el, { childList: true });
  }

  function tick(round) {
    var n = run();
    if (n && round < MAX_ROUNDS) setTimeout(function () { tick(round + 1); }, ROUND_MS);
  }

  function boot() {
    if (!hasNative()) return;          // 桌面预览不做兜底（离线数据本来就没名字接口）
    watchList();
    setTimeout(function () { tick(1); }, 2000);
    if (window.CLLog) window.CLLog('names.js 就绪');
  }

  M.fillNames = function () { return run(); };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
