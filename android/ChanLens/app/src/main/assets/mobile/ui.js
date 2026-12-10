/* ==========================================================================
 * ui.js —— 手机端外壳：把 PC 三栏改造成「单图 + 左右抽屉」
 *
 *   左抽屉 = 自选股列表（顺带收纳 加自选 / 批量导入 / 批量删除 三个按钮）
 *   右抽屉 = 参数面板（就是原来右侧的 .cl-side，平移出来，代码零改动）
 *
 * 做法是「搬 DOM + 加 class」，不重写任何原有逻辑：
 * 按钮元素是同一个节点被移动位置，app.js 绑的事件监听器照旧生效。
 * ========================================================================== */
(function () {
  'use strict';

  var M = window.CLMobile || (window.CLMobile = {});

  function q(sel) { return document.querySelector(sel); }

  function mkBtn(text, cls) {
    var b = document.createElement('button');
    b.className = 'mb-btn' + (cls ? ' ' + cls : '');
    b.textContent = text;
    b.type = 'button';
    return b;
  }

  function hasNative() { return typeof window.CLAndroid !== 'undefined'; }

  /* ------------------------------------------------------------ 工具区布局
   * 手机抽屉一行放得下 TOOLS_MAX 个小按钮。按钮太多时，超出的收进「更多」浮层。
   * 平铺哪些由动作表里的 pin 标记决定（常用操作固定露在外面，位置稳定，
   * 方便用按键映射类工具设快捷键）；一个 pin 都没有时退回按 TOOLS_MAX 切分。
   *
   * 这里只搬「自选」那一组（针对股票）。图表那一组另有去处：图表右上角的
   * 悬浮按钮（quickbar.js 配置），不进抽屉 —— 两块快捷区互不掺。
   *
   * 按钮不再由这里按 id 枚举 —— 那张 id 清单曾经漏掉新加的动作（v1.9.3 的
   * 「切换」按钮因此在手机上凭空消失），现在直接从工具区 DOM 里按文档顺序取。
   */
  var TOOLS_MAX = 4;

  function pinnedCount(items) {
    var n = 0;
    items.forEach(function (el) { if (el.getAttribute('data-pin') === '1') n++; });
    return n;
  }

  function layoutTools(tools, items) {
    var pin = pinnedCount(items);
    var overflow = pin ? items.length > pin : items.length > TOOLS_MAX;
    var keep = overflow ? (pin || TOOLS_MAX - 1) : items.length;

    items.slice(0, keep).forEach(function (el) { tools.appendChild(el); });
    if (!overflow) return;

    var panel = document.createElement('div');
    panel.className = 'mb-more-panel hidden';
    items.slice(keep).forEach(function (el) { panel.appendChild(el); });

    var more = document.createElement('span');
    more.className = 'app-side-add mb-more';
    more.textContent = '更多';
    more.title = '展开其余操作';

    var shut = function () {
      panel.classList.add('hidden');
      more.classList.remove('open');
    };
    more.addEventListener('click', function (e) {
      e.stopPropagation();
      panel.classList.toggle('hidden');
      more.classList.toggle('open', !panel.classList.contains('hidden'));
    });
    panel.addEventListener('click', shut);
    document.addEventListener('click', function (e) {
      if (!panel.classList.contains('hidden') && !tools.contains(e.target)) shut();
    });

    tools.appendChild(more);
    tools.appendChild(panel);
  }

  // 暴露给冒烟测试：验证「超过 4 个自动收进更多」
  M.TOOLS_MAX = TOOLS_MAX;
  M.layoutTools = layoutTools;

  function boot() {
    document.body.classList.add('cl-mobile');

    var bar = q('.app-bar');
    var side = q('.app-side');

    /* ---------------------------------------------------- 遮罩层 */
    var scrim = document.createElement('div');
    scrim.className = 'cl-scrim';
    scrim.addEventListener('click', closeDrawers);
    document.body.appendChild(scrim);

    /* ---------------------------------------------------- 顶栏按钮 */
    var menuBtn = mkBtn('自选', 'mb-menu');
    var fullBtn = mkBtn('全览', 'mb-full');
    var paramBtn = mkBtn('参数', 'mb-param');

    bar.insertBefore(menuBtn, bar.firstChild);
    bar.appendChild(fullBtn);
    bar.appendChild(paramBtn);

    menuBtn.addEventListener('click', function () { toggle('cl-drawer-left'); });
    paramBtn.addEventListener('click', function () { toggle('cl-drawer-right'); });
    fullBtn.addEventListener('click', function () { triggerAction('full'); });

    if (bar) {
      document.documentElement.style.setProperty('--cl-bar-h', bar.offsetHeight + 'px');
    }

    /* ---------------------------------------------------- 把操作按钮搬进左抽屉 */
    if (side) {
      var tools = document.createElement('div');
      tools.className = 'mb-side-tools';
      // 顺序 = 工具区里的文档顺序（CLPanel.WATCH_ACTIONS 的表序，pin 项在前）。
      // pin 的平铺，其余自动收进「更多」：
      // [+ 自选 | 批量导入 | 扫信号 | 更多] → 浮层里是 + 分类 / 批量删除
      var host = side.querySelector('.app-side-tools');
      var items = [].slice.call(host ? host.querySelectorAll('.app-side-add') : []);
      layoutTools(tools, items);
      var head = side.querySelector('.app-side-head');
      side.insertBefore(tools, head ? head.nextSibling : side.firstChild);
    }

    bindScanForce();
    hookDownloads();
    syncBack();
    bindTabVisibility();
    trackCurrentCode();
    if (window.CLLog) window.CLLog('ui.js 就绪');
  }

  /* ------------------------------------------ 记住上次看的股票
   * 手机内存紧张时（小米/红米的后台清理尤其激进）Activity 会被回收，
   * 重新打开就回到默认标的，正在看的那只丢了。这里把当前代码回传给原生
   * 存起来，下次启动通过 index.html?code=xxx 直接恢复。
   *
   * app.js 把 current 关在闭包里没导出，但会把代码写进 #curCode，
   * 所以观察这个节点就够了 —— 不需要改插件源码。
   */
  function trackCurrentCode() {
    if (!hasNative()) return;
    var el = document.getElementById('curCode');
    if (!el) return;
    var send = function () {
      var c = (el.textContent || '').trim();
      if (!/^\d{6}$/.test(c)) return;
      try { window.CLAndroid.setLastCode(c); } catch (e) { /* 预览环境忽略 */ }
    };
    if (window.MutationObserver) {
      new MutationObserver(send).observe(el, {
        childList: true, characterData: true, subtree: true
      });
    }
    send();
  }

  /* ------------------------------------------------------------ 周期标签
   * 标签栏是横向可滚动的。8 个周期在常见机型上能一行放全，但屏幕再窄一点
   * 就会滚动 —— 此时必须保证「当前周期」始终在可视区内，否则用户看不出
   * 现在是哪个级别。切换周期后把它滚进来。
   */
  function ensureActiveTabVisible() {
    var t = document.querySelector('.cl-tab.cl-active');
    if (t && t.scrollIntoView) {
      try { t.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }
      catch (e) { t.scrollIntoView(false); }
    }
  }

  function bindTabVisibility() {
    document.addEventListener('click', function (e) {
      var tab = e.target && e.target.closest ? e.target.closest('.cl-tab') : null;
      if (tab) setTimeout(ensureActiveTabVisible, 0);
    }, true);
    setTimeout(ensureActiveTabVisible, 400);   // 面板异步构建，等它出来
  }

  /* ------------------------------------------------------------ 抽屉 */
  function isOpen(cls) { return document.body.classList.contains(cls); }

  function closeDrawers() {
    document.body.classList.remove('cl-drawer-left', 'cl-drawer-right');
    syncBack();
  }

  function toggle(cls) {
    var other = cls === 'cl-drawer-left' ? 'cl-drawer-right' : 'cl-drawer-left';
    var wasOpen = isOpen(cls);
    document.body.classList.remove(other);
    if (wasOpen) document.body.classList.remove(cls);
    else document.body.classList.add(cls);
    syncBack();
  }

  function syncBack() {
    var any = isOpen('cl-drawer-left') || isOpen('cl-drawer-right');
    try { hasNative() && window.CLAndroid.setBackIntercepted(any); }
    catch (e) { /* 桌面预览时无桥，忽略 */ }
  }

  /* ------------------------------------------------- 触发一个动作
   * 首选路径：直接调 app.js 的动作入口 ChanLensApp.runAction（唯一执行出口）。
   *
   * 旧路径是「按文案在参数面板里找到同名按钮再 click 它」，靠一张手抄的
   * ACTION_LABEL 表做 key -> 文案映射 —— 表漏一项，对应按钮点了就静默没反应，
   * 且没有任何报错（1.9.5 的右上角「切换」就是这么坏的：quickbar 的候选表里
   * 有 kline，这张表没有，于是一直没生效）。现在这张表只在拿不到 runAction
   * 时兜底，并且优先从 CLPanel 的动作表里现取，不再手抄。 */
  var ACTION_LABEL = {
    // 自选组（针对股票）
    add: '+ 自选',
    import: '批量导入',
    scan: '扫信号',
    cat: '+ 分类',
    del: '批量删除',
    // 右上角组（针对图表）
    full: '全览',
    recalc: '重算',
    export: '导出JSON',
    shot: '保存截图',
    extra: '额外',
    reset: '重置参数',
    kline: '切换'
  };

  function labelMap() {
    var P = window.CLPanel;
    if (P && typeof P.actionList === 'function') {
      var out = {};
      ['chart', 'watch'].forEach(function (g) {
        P.actionList(g).forEach(function (a) { out[a.key] = a.label; });
      });
      return out;
    }
    return ACTION_LABEL;
  }

  function triggerAction(act) {
    if (window.ChanLensApp && typeof window.ChanLensApp.runAction === 'function') {
      window.ChanLensApp.runAction(act);
      return;
    }
    var want = labelMap()[act];
    if (!want) { if (window.CLLog) window.CLLog('未登记的动作: ' + act); return; }
    var scope = q('.cl-panel');
    if (!scope) { if (window.CLLog) window.CLLog('面板尚未就绪'); return; }
    var btns = scope.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      var txt = (btns[i].textContent || '').trim();
      if (txt === want) { btns[i].click(); return; }
    }
    for (var j = 0; j < btns.length; j++) {
      if ((btns[j].textContent || '').indexOf(want) >= 0) { btns[j].click(); return; }
    }
    if (window.CLLog) window.CLLog('未找到动作按钮: ' + act);
  }

  /* -------------------------------------------- 让「导出」在手机上真的能存 */
  /**
   * 网页的 <a download> 在 WebView 里不会触发下载。
   * 这里捕获这类点击，把 data:/blob: 内容转成 base64 交给原生写入下载目录。
   */
  /* ------------------------------------------------ 扫信号：长按 = 强制重扫
   * app.js 里「Shift+点击」才会忽略 30 分钟内的缓存全部重扫，手机上没有
   * Shift 键。这里把长按映射过去（粘性不代表代码可以直接改：app.js 是
   * 同步过来的插件源码，改了下次 sync_web.py 会覆盖）。
   */
  function bindScanForce() {
    var btn = document.getElementById('scanBtn');
    if (!btn) return;

    var HOLD = 500, SLOP = 10;
    var timer = null, sx = 0, sy = 0, swallow = 0;

    btn.title = '扫描自选列表最新缠论信号（长按 = 忽略缓存强制重扫）';

    /* 结果播报：扫描进度与结论都写在参数面板的 .cl-status 里，
     * 而手机上那个面板平时是收起的 —— 扫完不提示，用户只能盯着列表猜。
     * 这里盯按钮文案：'扫描中…' → '扫信号' 就是一次扫描结束。 */
    var scanning = false;
    if (window.MutationObserver) {
      new MutationObserver(function () {
        var t = (btn.textContent || '').trim();
        if (t === '扫描中…') { scanning = true; return; }
        if (scanning && t === '扫信号') {
          scanning = false;
          var st = document.querySelector('.cl-status');
          if (st && st.textContent) M.toast(st.textContent);
        }
      }).observe(btn, { childList: true, characterData: true, subtree: true });
    }

    btn.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) { clearTimeout(timer); timer = null; return; }
      var t = e.touches[0];
      sx = t.clientX; sy = t.clientY;
      clearTimeout(timer);
      timer = setTimeout(function () {
        timer = null;
        try { if (navigator.vibrate) navigator.vibrate(12); } catch (err) { /* 无权限就算了 */ }
        swallow = Date.now() + 600;
        if (window.ChanLensApp && window.ChanLensApp.runScan) {
          window.ChanLensApp.runScan(true);
        } else if (window.CLLog) {
          window.CLLog('runScan 不可用');
        }
      }, HOLD);
    }, { passive: true });

    btn.addEventListener('touchmove', function (e) {
      if (!timer) return;
      var t = e.touches[0];
      if (Math.abs(t.clientX - sx) > SLOP || Math.abs(t.clientY - sy) > SLOP) {
        clearTimeout(timer); timer = null;
      }
    }, { passive: true });

    ['touchend', 'touchcancel'].forEach(function (type) {
      btn.addEventListener(type, function () {
        clearTimeout(timer); timer = null;
      }, { passive: true });
    });

    // 长按结束后浏览器会补一个 click，不拦的话等于又扫一次（非强制）
    btn.addEventListener('click', function (e) {
      if (Date.now() >= swallow) return;
      e.stopPropagation();
      e.preventDefault();
    }, true);
  }

  function hookDownloads() {
    if (!hasNative()) return;
    document.addEventListener('click', function (e) {
      var a = e.target && e.target.closest ? e.target.closest('a[download]') : null;
      if (!a) return;
      e.preventDefault();
      e.stopPropagation();
      var name = a.getAttribute('download') || 'chanlens_export';
      var href = a.href || '';

      function send(b64) {
        try {
          window.CLAndroid.saveFile(name, b64);
        } catch (err) {
          if (window.CLLog) window.CLLog('保存失败: ' + err);
        }
      }

      if (href.indexOf('data:') === 0) {
        var comma = href.indexOf(',');
        send(href.slice(comma + 1));
      } else if (href.indexOf('blob:') === 0) {
        fetch(href).then(function (r) { return r.blob(); }).then(function (bl) {
          var fr = new FileReader();
          fr.onloadend = function () {
            var s = String(fr.result || '');
            var c = s.indexOf(',');
            send(s.slice(c + 1));
          };
          fr.readAsDataURL(bl);
        }).catch(function (err) {
          if (window.CLLog) window.CLLog('读取 blob 失败: ' + err);
        });
      }
    }, true);
  }

  /* ------------------------------------------------------ 对外接口 */
  M.closeDrawers = closeDrawers;
  M.toggleDrawer = toggle;
  M.triggerAction = triggerAction;

  /** 轻提示：真机走原生 Toast（WebView 的 alert 会打断操作） */
  M.toast = function (msg) {
    if (hasNative()) {
      try { window.CLAndroid.toast(msg); return; } catch (e) { /* 落到 console */ }
    }
    if (window.CLLog) window.CLLog('[toast] ' + msg);
  };
  M.onResume = function () {
    if (window.CLLog) window.CLLog('onResume');
    // 切回 app：只拉追踪股行情做一次检查（一次小批量请求，通常几只），
    // 跃迁直接进通知栏。trackMap 没就绪时这里空转，加载完由 10 分钟兜底接管。
    try {
      if (window.ChanLensApp && typeof window.ChanLensApp.refreshTracked === 'function') {
        window.ChanLensApp.refreshTracked();
      }
    } catch (e) { /* 通知链路不该影响恢复现场 */ }
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
