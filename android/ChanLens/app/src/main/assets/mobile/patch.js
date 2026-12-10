/* ==========================================================================
 * patch.js —— 在 app.js 之前执行，只做两件「外壳级」改造：
 *
 *   1. 把三周期同屏改成单图（手机竖屏放不下三张）
 *   2. 让画布高度自适应剩余空间，并且自纠正
 *      —— 包装 view.draw()，每次绘制前先把高度算对，
 *         这样无论谁触发重绘（切股、改周期、旋屏）都不会出现高度错乱
 *
 * 依然不修改任何原始文件：CLPanel.create / CLRenderer.create 只是被包了一层。
 * ========================================================================== */
(function () {
  'use strict';

  var CONFIG = {
    chartCount: 1,        // 单图模式
    minChartH: 200
  };

  /** 把画布高度撑满 .cl-main 的剩余空间 */
  function fitCanvas(canvas) {
    var main = canvas && canvas.parentElement;
    if (!main) return;

    var siblingH = 0;
    var kids = main.children;
    for (var i = 0; i < kids.length; i++) {
      if (kids[i] === canvas) continue;
      // 脱离文档流的元素（悬浮层、抽屉）不占高度，算进去会把画布压矮
      var pos = window.getComputedStyle(kids[i]).position;
      if (pos === 'absolute' || pos === 'fixed') continue;
      var kh = kids[i].offsetHeight || 0;
      if (kh > 0) siblingH += kh + 6;              // 跳过已被隐藏的行
    }
    var cs = window.getComputedStyle(main);
    var pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);

    var h = main.clientHeight - pad - siblingH - 10;
    if (!isFinite(h) || h <= 0) return;
    h = Math.max(CONFIG.minChartH, Math.floor(h));

    if (Math.abs((canvas.clientHeight || 0) - h) > 1) {
      canvas.style.height = h + 'px';
    }
  }

  /** 找到页面上所有画布对应的 ChartView 实例 */
  function allViews() {
    var out = [];
    var cs = document.querySelectorAll('canvas.cl-chart');
    for (var i = 0; i < cs.length; i++) {
      if (cs[i].__clv) out.push(cs[i].__clv);
    }
    return out;
  }

  function redrawAll() {
    allViews().forEach(function (v) {
      fitCanvas(v.canvas);
      v.draw();
    });
  }

  window.CLMobile = {
    config: CONFIG,
    fitCanvas: fitCanvas,
    allViews: allViews,
    redrawAll: redrawAll
  };

  /* --------------------------------------------------- 包一层面板创建 */
  var _panelCreate = CLPanel.create;
  CLPanel.create = function (options) {
    options = options || {};
    options.chartCount = CONFIG.chartCount;
    options.chartHeights = null;          // 高度交给 fitCanvas 自纠正
    var panel = _panelCreate(options);
    wrapStatus(panel);
    return panel;
  };

  /* ------------------------------------------------------- 状态栏文案整形
   * app.js 的文案是给 PC 多图版写的。手机单图下点「全览」会提示
   * 「已全览：两图均显示完整数据区间」—— 界面里明明只有一张图，还带一句
   * 「两图联动按同比缩放」，既误导又白占一行高度（横屏寸土寸金）。
   * 这里只做字符串整形，不碰插件源码，原文案一变就自然失效。
   */
  var STATUS_FIX = [
    // 2.5.1 插件三图改两图后的文案（当前）
    ['滚轮缩放 · 拖拽平移 · 「全览」看全部 · 两图联动按同比缩放 · 数据来源',
      '单指平移 · 双指缩放 · 单击读数 · 长按标记 · 来源'],
    ['已全览：两图均显示完整数据区间', '已全览：当前周期显示完整数据'],
    // 旧文案，留着当兜底：将来这段又改回去也不会立刻露出 PC 话术
    ['滚轮缩放 · 拖拽平移 · 「全览」看全部 · 三图联动按同比缩放 · 数据来源',
      '单指平移 · 双指缩放 · 单击读数 · 长按标记 · 来源'],
    ['滚轮缩放 · 拖拽平移 · 双击复位 · 「全览」看全部 · 三图联动按同比缩放 · 数据来源',
      '单指平移 · 双指缩放 · 单击读数 · 长按标记 · 来源'],
    ['已全览：三图均显示完整数据区间', '已全览：当前周期显示完整数据'],
    ['两图一键显示完整数据区间（免滚轮）', '显示完整数据区间'],
    ['三图一键显示完整数据区间（免滚轮）', '显示完整数据区间']
  ];

  function shapeStatus(text) {
    var t = String(text == null ? '' : text);
    for (var i = 0; i < STATUS_FIX.length; i++) {
      t = t.split(STATUS_FIX[i][0]).join(STATUS_FIX[i][1]);
    }
    return t.replace(/[三两]图/g, '当前图');
  }

  function wrapStatus(panel) {
    if (!panel || panel.__clStatusPatched || typeof panel.setStatus !== 'function') return;
    panel.__clStatusPatched = true;
    var _setStatus = panel.setStatus.bind(panel);
    panel.setStatus = function (text, isErr) { return _setStatus(shapeStatus(text), isErr); };
  }

  /* --------------------------------------------------- 名称接口加固 + 备源
   * app.js 的 resolveMissingNames 只在启动和批量导入时各跑一次，失败被
   * .catch 静默吞掉、永不重试。真机上一次网络抖动，自选列表就会长期只剩
   * 代码（PC 端网络稳，所以没暴露）。
   *
   * 这里做三件事：
   *   1. 加超时
   *   2. 把「返回空名字」也当成失败（app.js 判断是 `if (q && q.name)`，
   *      拿到 {name:''} 会当成功而不再重试）
   *   3. **加备源**：主源 push2 是东财行情接口，实测会整段不可达
   *      （curl 报 Empty reply from server、Chrome 报 Failed to fetch，
   *      全网都这样）。它一挂，名字就永远补不上 —— 而名字完全可以从
   *      别的接口拿。插件的 fetchKline 早就做了「东财 → 新浪」降级，
   *      fetchName 却只有单源，这里把它补齐。
   *
   * 重试放在原生层做（见 JsBridge.httpGet）：失败原因是网络层直接断连，
   * 由原生统一重试 + 控并发，对所有请求都有效。JS 层再叠一层重试只会让
   * 失败路径变成 9 次请求、拖很久。
   */
  var NAME_TIMEOUT = 20000;

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var done = false;
      var timer = setTimeout(function () {
        if (!done) { done = true; reject(new Error('timeout')); }
      }, ms);
      promise.then(function (v) {
        if (done) return;
        done = true; clearTimeout(timer); resolve(v);
      }, function (e) {
        if (done) return;
        done = true; clearTimeout(timer); reject(e);
      });
    });
  }

  /** 备源一：东财搜索联想接口。插件自己就用它做拼音搜索，返回结构里带 Name，
   *  而且是 UTF-8 JSON，解析最省事。 */
  function nameViaSearch(code) {
    return Promise.resolve()
      .then(function () { return CLMarket.searchSuggest(code); })
      .then(function (list) {
        list = list || [];
        for (var i = 0; i < list.length; i++) {
          if (list[i].code === code && list[i].name) return list[i].name;
        }
        return (list[0] && list[0].name) || '';
      });
  }

  /** 备源二：腾讯行情。响应形如 v_sh512880="1~证券ETF国泰~512880~...";，
   *  第二段就是名字。接口声明 charset=GBK，OkHttp 会按声明解码，
   *  所以中文不会乱码（桥传回 JS 时已经是 UTF-8）。 */
  function nameViaTencent(code) {
    var secid = (CLMarket.toSecid ? CLMarket.toSecid(code) : '0.' + code).split('.');
    var symbol = (secid[0] === '1' ? 'sh' : 'sz') + secid[1];
    return Promise.resolve()
      .then(function () { return fetch('https://qt.gtimg.cn/q=' + symbol); })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.text();
      })
      .then(function (text) {
        var m = /="([^"]*)"/.exec(text);
        if (!m) return '';
        var parts = m[1].split('~');
        return parts[1] || '';
      });
  }

  function hardenFetchName() {
    if (!window.CLMarket || typeof CLMarket.fetchName !== 'function') return;
    if (CLMarket.__clHardened) return;
    CLMarket.__clHardened = true;

    var _fetchName = CLMarket.fetchName;
    CLMarket.fetchName = function (code) {
      return withTimeout(Promise.resolve().then(function () { return _fetchName(code); }), NAME_TIMEOUT)
        .then(function (q) {
          if (q && q.name) return q;
          throw new Error('empty name');
        })
        .catch(function (e) {
          var why = (e && e.message) || String(e);
          return withTimeout(nameViaSearch(code), NAME_TIMEOUT)
            .catch(function (e2) {
              if (window.CLLog) window.CLLog('名称备源1(搜索)失败 ' + code + ': ' + (e2 && e2.message));
              return withTimeout(nameViaTencent(code), NAME_TIMEOUT);
            })
            .then(function (name) {
              if (!name) throw new Error('备源也没拿到名字（主源: ' + why + '）');
              if (window.CLLog) window.CLLog('名称走备源 ' + code + ' -> ' + name + '（主源失败: ' + why + '）');
              return { code: code, name: name, price: null, pct: null };
            });
        });
    };
  }
  hardenFetchName();

  /* --------------------------------------------------- 包一层视图创建 */
  var _viewCreate = CLRenderer.create;
  CLRenderer.create = function (canvas, options) {
    var view = _viewCreate(canvas, options);
    canvas.__clv = view;                  // 触摸手势靠它拿到 ChartView
    if (!view.__clPatched) {
      view.__clPatched = true;
      var _draw = view.draw.bind(view);
      view.draw = function () {
        fitCanvas(canvas);
        return _draw();
      };
    }
    return view;
  };

  /* --------------------------------------------------- 旋屏 / 尺寸变化 */
  var timer = null;
  function onResize() {
    clearTimeout(timer);
    timer = setTimeout(redrawAll, 120);
  }
  window.addEventListener('resize', onResize);
  window.addEventListener('orientationchange', function () {
    setTimeout(redrawAll, 320);           // 等系统旋屏动画结束再量尺寸
  });

  if (window.CLLog) window.CLLog('patch.js 就绪，单图模式');
})();
