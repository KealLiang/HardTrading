/* ==========================================================================
 * quickbar.js —— 右上角悬浮按钮（FAB）可配置化（1.5.3）
 *
 * 之前 FAB 固定「全屏 / 标记 / 定位 / 删除」，面板「操作」区固定
 * 「全览 / 重算 / 导出JSON / 保存截图 / 重置参数」，两边互不相通。
 * 盘中最常用的是「重算」，却要点开抽屉才能按到 —— 本模块把两边打通：
 *
 *   - 可选操作：全屏、标记（含定位/删除两个附属钮）、全览、重算、
 *     导出JSON、保存截图、额外、重置参数
 *   - 选中的放 FAB，其余留在面板「操作」区（对应按钮自动隐藏）
 *   - 配置存 chrome.storage.local（桥接垫片落原生存储），默认
 *     [全屏, 重算]，上限 4 个（横屏横排 / 竖屏竖排都是 4 个的空间）
 *
 * 实现约束：不改 ui/panel.js（它在 sync_web.py 同步清单里，改了会造成
 * 两端分叉）。面板里的「右上角」配置区、「操作」区按钮显隐，全部由本模块
 * 用 MutationObserver 动态注入/维护；FAB 上新增的面板类按钮也由本模块
 * 创建，dataset.k 用 qb- 前缀避免和原生按钮的 key 混淆。
 *
 * 加载位置在 fullscreen.js 之后：需要它建好的 .cl-fab 容器与 M.syncFab。
 * ========================================================================== */
(function () {
  'use strict';

  var M = window.CLMobile || (window.CLMobile = {});
  var STORE_KEY = 'chanlens.quickbar.v1';
  var DEFAULT = ['fullscreen', 'recalc'];
  var MAX = 4;

  /* 全部可选操作。前两个是 FAB 原生按钮（fullscreen.js 创建），本模块只控制
   * 显隐；后面五个是从面板「操作」区挪上来的，按钮由本模块创建，
   * 点击复用 ui.js 的 triggerAction（按文本找到面板按钮触发其原有回调，
   * 按钮即使被隐藏也能触发，逻辑仍走 app.js 的 onAction 单一出口）。 */
  var NATIVE = [
    { k: 'fullscreen', label: '全屏' },
    { k: 'mark', label: '标记' }
  ];
  /* 与面板「操作」区「右上角 · 针对图表」那一块一一对应（1.7.0 补上「额外」，
     1.9.3 补上「切换」，顺序也跟着面板走）：漏一个，用户想把某个操作挪到
     右上角时就会找不到它。自选那一组（+自选/批量导入/扫信号/+分类/批量删除）
     是针对股票的，不在这里 —— 两块快捷区互不掺。 */
  var PANEL_ACTIONS = [
    { k: 'full', label: '全览' },
    { k: 'recalc', label: '重算' },
    { k: 'export', label: '导出JSON' },
    { k: 'shot', label: '保存截图' },
    { k: 'extra', label: '额外' },
    { k: 'reset', label: '重置参数' },
    { k: 'kline', label: '切换' }
  ];

  /* 候选表不再手抄：优先从 CLPanel.actionList('chart') 现取（那张表是唯一
     数据源），取不到才用上面的兜底。手抄会漏 —— 1.9.5 的「切换」在候选表里
     有、但 ui.js 的映射表里没有，右上角按钮点了静默无效，就是这个道理。
     两份兜底的完整性由 check_web.js 校验（必须与 CLPanel 动作表一致）。 */
  function panelActions() {
    var P = window.CLPanel;
    if (P && typeof P.actionList === 'function') {
      var l = P.actionList('chart');
      if (l && l.length) {
        return l.map(function (a) { return { k: a.key, label: a.label }; });
      }
    }
    return PANEL_ACTIONS;
  }

  function items() { return NATIVE.concat(panelActions()); }

  var list = DEFAULT.slice();
  var ready = false;
  var qbBtns = {};            // act.k -> button（本模块创建的 FAB 按钮）

  function has(k) { return list.indexOf(k) >= 0; }
  M.quickHas = has;

  /** 测试/调试用：直接改配置（sanitize -> 保存 -> 应用）。传空/非法数组回落默认。 */
  M.quickSet = function (arr) { list = sanitize(arr || []); save(); applyAll(); };

  /* ------------------------------------------------------------ 持久化 */
  function sanitize(arr) {
    var out = [];
    items().forEach(function (a) { if (arr && arr.indexOf(a.k) >= 0) out.push(a.k); });
    if (!out.length || out.length > MAX) out = DEFAULT.slice();
    return out;
  }

  function load() {
    try {
      chrome.storage.local.get(STORE_KEY, function (box) {
        var v = box && box[STORE_KEY];
        if (Array.isArray(v)) list = sanitize(v);
        ready = true;
        applyAll();
      });
    } catch (e) { ready = true; applyAll(); /* 预览环境无桥 */ }
  }

  function save() {
    try {
      var box = {};
      box[STORE_KEY] = list;
      chrome.storage.local.set(box);
    } catch (e) { /* 忽略 */ }
  }

  /* ------------------------------------------ FAB 上的面板操作按钮 */
  function ensureFabBtns() {
    var fab = M.fabEl;
    if (!fab) return;
    panelActions().forEach(function (a) {
      var b = qbBtns[a.k];
      if (!b) {
        b = document.createElement('button');
        b.type = 'button';
        b.className = 'cl-fab-btn';
        b.dataset.k = 'qb-' + a.k;
        b.textContent = a.label;
        b.title = a.k === 'recalc'
          ? '重算（长按 = 忽略本地缓存强制重新取数；可在设置「右上角」里移入/移出）'
          : a.label + '（可在设置「右上角」里移入/移出）';
        b.addEventListener('click', function () {
          if (M.triggerAction) M.triggerAction(a.k);
        });
        qbBtns[a.k] = b;
      }
      if (b.parentNode !== fab) fab.appendChild(b);
      b.style.display = has(a.k) ? '' : 'none';
    });
  }

  /* ------------------------------------------ 面板「操作」区显隐 */
  function findActionHead(side) {
    var hs = side.querySelectorAll('h4');
    for (var i = 0; i < hs.length; i++) {
      if ((hs[i].textContent || '').trim() === '操作') return hs[i];
    }
    return null;
  }

  /** 「操作」区分成两块后，图表那一块的行上有 .cl-act-chart 标记；
      旧结构（h4 后面直接跟一行按钮）也留一条兜底路径。自选那一块不动。 */
  function panelActionBtns(side) {
    var rows = side.querySelectorAll('.cl-act-chart');
    if (rows.length) {
      var out = [];
      for (var r = 0; r < rows.length; r++) {
        var bs = rows[r].querySelectorAll('button');
        for (var b = 0; b < bs.length; b++) out.push(bs[b]);
      }
      return out;
    }
    var head = findActionHead(side);
    var row = head && head.nextElementSibling;      // 「操作」标题下面那行按钮
    if (!row || !row.classList.contains('cl-row')) return [];
    return [].slice.call(row.querySelectorAll('button'));
  }

  function hidePanelActions(side) {
    var btns = panelActionBtns(side);
    var acts = panelActions();
    for (var i = 0; i < btns.length; i++) {
      // 首选 data-key（面板按钮自带，不随文案变）；老结构没有就退回按文案匹配
      var k = btns[i].dataset ? btns[i].dataset.key : null;
      var hit = null;
      for (var j = 0; j < acts.length; j++) {
        if (acts[j].k === k ||
            acts[j].label === (btns[i].textContent || '').trim()) { hit = acts[j].k; break; }
      }
      btns[i].style.display = (hit && has(hit)) ? 'none' : '';
    }
  }

  /* ------------------------------------------ 「右上角」配置区（折叠勾选）
   *
   * 用「一行摘要 + 展开勾选」而不是一排 pill：那排 pill 和下面「操作」区
   * 的按钮长得太像，容易被当成同一个功能的重复入口。默认收起，只占一行；
   * 点开才是勾选列表（☑ = 已放右上角）。
   *
   * 面板 buildSide 会整体重建 side，这里跟着重建；展开状态记在 open 里，
   * 重建后保持一致。 */
  var open = false;

  function labelOf(k) {
    var it = items();
    for (var i = 0; i < it.length; i++) if (it[i].k === k) return it[i].label;
    return k;
  }

  function buildChips(side) {
    var head = findActionHead(side);
    if (!head) return;

    var h = document.createElement('h4');
    h.textContent = '右上角';

    var sum = document.createElement('div');
    sum.className = 'cl-quick-sum';
    var txt = document.createElement('span');
    var caret = document.createElement('span');
    caret.className = 'cl-caret';
    sum.appendChild(txt);
    sum.appendChild(caret);
    sum.addEventListener('click', function () { open = !open; applyAll(); });

    var list = document.createElement('div');
    list.className = 'cl-quick-list';
    items().forEach(function (a) {
      var it = document.createElement('div');
      it.className = 'cl-qitem';
      it.dataset.k = a.k;
      var box = document.createElement('i');
      box.className = 'cl-qbox';
      var lb = document.createElement('span');
      lb.textContent = a.label;
      it.appendChild(box);
      it.appendChild(lb);
      list.appendChild(it);
    });
    var rst = document.createElement('div');
    rst.className = 'cl-qreset';
    rst.dataset.k = '__default';
    rst.textContent = '恢复默认';
    list.appendChild(rst);
    list.addEventListener('click', onChipClick);

    var help = document.createElement('div');
    help.className = 'cl-help';
    help.textContent = '点上面一行展开勾选（最多 ' + MAX + ' 个），未勾选的留在下方「操作」里';

    side.insertBefore(h, head);
    side.insertBefore(sum, head);
    side.insertBefore(list, head);
    side.insertBefore(help, head);
  }

  /** 勾选列表点击：勾选项（data-k = 操作）/ 「恢复默认」（data-k = __default） */
  function onChipClick(e) {
    var c = e.target && e.target.closest ? e.target.closest('.cl-qitem, .cl-qreset') : null;
    if (!c) return;
    var k = c.dataset.k;
    if (k === '__default') {
      list = DEFAULT.slice();
    } else if (has(k)) {
      list = list.filter(function (x) { return x !== k; });
      if (!list.length) {
        if (M.toast) M.toast('右上角至少保留一个操作');
        list = [k];
      }
    } else {
      if (list.length >= MAX) {
        if (M.toast) M.toast('右上角最多放 ' + MAX + ' 个，先移走一个');
        return;
      }
      list.push(k);
    }
    save();
    applyAll();
  }

  /* ------------------------------------------ 重算：长按 = 忽略缓存强制重取
   *
   * 「重算」= app.js 里的 datasets = {} + rebuild()，只清掉内存里的 K 线；
   * 取数仍走 CLDataSource.getKlines，而 content/datasource.js 还有一层
   * LOCAL_TTL = 45s 的缓存 —— 45 秒内连点重算会命中它，既不联网、画面看着
   * 也没变化。盘中要看到最新那根，得绕过这层。
   *
   * 长按（500ms）先 clearCache() 再走重算，语义和【扫信号】「长按 = 强制
   * 重扫」一致。事件是委托到 document 的：面板 buildSide 会整体重建 side，
   * 操作区那个「重算」按钮绑在元素上会跟着丢。 */
  var HOLD_MS = 500, HOLD_SLOP = 10;
  var holdTimer = null, holdEl = null, holdX = 0, holdY = 0, holdSwallow = 0;

  function isRecalcBtn(el) {
    if (!el || el.tagName !== 'BUTTON') return false;
    if (el.dataset && el.dataset.k === 'qb-recalc') return true;
    return (el.textContent || '').trim() === '重算' && !!el.closest('.cl-side');
  }

  function clearHold() { clearTimeout(holdTimer); holdTimer = null; }

  /** 强制重算：清 45 秒缓存 -> 重算 -> 拦掉长按后浏览器补的那次 click */
  function forceRecalc() {
    var cleared = false;
    try {
      if (window.CLDataSource && typeof window.CLDataSource.clearCache === 'function') {
        window.CLDataSource.clearCache();
        cleared = true;
      }
    } catch (e) { /* 预览环境没有该模块 */ }
    try { if (navigator.vibrate) navigator.vibrate(15); } catch (e) { /* 无权限就算了 */ }
    if (M.toast) M.toast(cleared ? '强制重算：已忽略本地缓存重新取数' : '强制重算');
    if (M.triggerAction) M.triggerAction('recalc');
    // 兜底换源的结论写在状态栏里（app.js）：强刷完念一遍，免得他以为强刷没生效。
    // 取数 + 换源 + 重绘都不快，等一会儿再读。
    setTimeout(function () {
      var st = document.querySelector('.cl-status');
      var m = st && st.textContent
        ? st.textContent.match(/（[^）]*日线未更新当日[^）]*）/) : null;
      if (m && M.toast) M.toast(m[0].replace(/^（|）$/g, ''));
    }, 1800);
    // 放在 triggerAction 之后：triggerAction 是同步 click 面板按钮，
    // 先设窗口会把自己这次点击也拦掉
    holdSwallow = Date.now() + 600;
  }
  M.forceRecalc = forceRecalc;

  function bindHoldRecalc() {
    document.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) { clearHold(); return; }
      var el = e.target && e.target.closest ? e.target.closest('button') : null;
      if (!isRecalcBtn(el)) return;
      var t = e.touches[0];
      holdEl = el; holdX = t.clientX; holdY = t.clientY;
      clearTimeout(holdTimer);
      holdTimer = setTimeout(function () { holdTimer = null; forceRecalc(); }, HOLD_MS);
    }, { passive: true });

    document.addEventListener('touchmove', function (e) {
      if (!holdTimer) return;
      var t = e.touches[0];
      if (Math.abs(t.clientX - holdX) > HOLD_SLOP ||
          Math.abs(t.clientY - holdY) > HOLD_SLOP) clearHold();
    }, { passive: true });

    ['touchend', 'touchcancel'].forEach(function (type) {
      document.addEventListener(type, clearHold, { passive: true });
    });

    // 长按抬起后浏览器还会补一次 click，不拦的话等于又做一次普通重算
    document.addEventListener('click', function (e) {
      if (Date.now() >= holdSwallow) return;
      var el = e.target && e.target.closest ? e.target.closest('button') : null;
      if (el === holdEl) { e.stopPropagation(); e.preventDefault(); }
    }, true);
  }

  /* ------------------------------------------------------------ 应用 */
  function applyAll() {
    if (!ready) return;
    // 下面这些刷新会改 DOM（摘要文本、勾选态、按钮显隐），先摘掉 observer：
    // 否则「改 DOM -> observer -> 再改 DOM」会每 120ms 抖一次
    if (mo) mo.disconnect();
    try {
      ensureFabBtns();
      if (M.syncFab) M.syncFab();          // 原生按钮（全屏/标记/定位/删除）按配置显隐
      var side = document.querySelector('.cl-side');
      if (side) {
        if (!side.querySelector('.cl-quick-list')) buildChips(side);
        var sum = side.querySelector('.cl-quick-sum');
        if (sum && sum.firstChild) {
          sum.firstChild.textContent = '右上角：' + list.map(labelOf).join(' / ');
          sum.lastChild.textContent = open ? '收起 ▴' : '展开 ▾';
        }
        var items = side.querySelectorAll('.cl-quick-list .cl-qitem');
        for (var i = 0; i < items.length; i++) {
          items[i].className = 'cl-qitem' + (has(items[i].dataset.k) ? ' cl-on' : '');
        }
        var lst = side.querySelector('.cl-quick-list');
        if (lst) lst.style.display = open ? 'block' : 'none';
        hidePanelActions(side);
      }
    } finally {
      if (mo) mo.observe(document.body, { childList: true, subtree: true });
    }
  }

  /* 面板 buildSide 会在「重置参数」等时机整体重建，「右上角」配置区跟着被清掉，
   * 这里监听重建并重新注入。applyAll 期间会临时 disconnect（见函数内注释）。 */
  var mo = null;
  var moTimer = null;
  function boot() {
    load();
    bindHoldRecalc();
    mo = new MutationObserver(function () {
      if (moTimer || !ready) return;
      moTimer = setTimeout(function () {
        moTimer = null;
        applyAll();
      }, 120);
    });
    mo.observe(document.body, { childList: true, subtree: true });
    if (window.CLLog) window.CLLog('quickbar.js 就绪');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
