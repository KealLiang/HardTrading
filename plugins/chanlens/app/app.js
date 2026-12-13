/* ==========================================================================
 * app.js —— ChanLens App 外壳
 *
 * 这是扩展自己的页面（chrome-extension://），不再依赖任何第三方站点：
 *   顶栏：代码/拼音搜索 + 自选股快速切换
 *   主体：复用 ui/panel.js（嵌入模式）+ chart/renderer.js 自绘
 * 数据仍然走 background service worker 代理，因此不受页面 CORS 限制。
 * ========================================================================== */
'use strict';

(function () {
  'use strict';

  var WL_KEY = 'chanlens.watchlist.v1';

  var stage = document.getElementById('stage');
  var searchInput = document.getElementById('search');
  var suggestBox = document.getElementById('suggest');
  var listEl = document.getElementById('watchlist');
  var curNameEl = document.getElementById('curName');
  var curCodeEl = document.getElementById('curCode');
  /* 两个快捷区，各渲染各的，互不掺：
     自选区 = 针对股票（+自选/批量导入/扫信号/+分类/批量删除，手机端搬进左抽屉）；
     顶栏右侧 = 针对图表（全览/重算/切换… 平铺三个，其余收进「更多」）。
     事件统一走 runAction(key, ev) —— 不再每个按钮各绑一份，避免行为漂移。 */
  CLPanel.renderActions(document.querySelector('.app-side-tools'), runAction, 'watch');
  CLPanel.renderActions(document.querySelector('.app-chart-tools'), runAction, 'chart',
    { fold: true });

  var addBtn = document.getElementById('addBtn');
  var importBtn = document.getElementById('importBtn');
  var delBtnEl = document.getElementById('delBtn');

  var watchlist = [];
  var current = { code: null, name: '' };
  var panel = null;
  var views = [];
  /* K 线数据缓存：'<code>|<period>' -> getKlines 的结果（1.9.9 起多槽 LRU）。
     以前每周期只存当前一只股、换股就清空 —— 来回对比两只股每次都全量重拉+重算。
     现在换股/切周期都保留其他槽，切回来直接用（分析结果连着数据一起省掉）。
     容量 DATASET_MAX 槽，超限淘汰最久未写入的；「重算」/换源/改复权仍整体清空。 */
  var datasets = {};
  var DATASET_MAX = 8;
  function dsKey(code, period) { return code + '|' + period; }
  function dsPut(code, period, data) {
    data._at = Date.now();
    datasets[dsKey(code, period)] = data;
    var keys = Object.keys(datasets);
    while (keys.length > DATASET_MAX) {
      var oldest = null, ot = Infinity;
      keys.forEach(function (k) {
        var at = datasets[k]._at || 0;
        if (at < ot) { ot = at; oldest = k; }
      });
      if (oldest == null) break;
      delete datasets[oldest];
      keys = Object.keys(datasets);
    }
  }
  var syncing = false;
  var suggestItems = [];
  var activeSuggest = -1;
  var quotes = {};            // code -> {price, pct}，自选列表右侧的涨跌幅
  var quoteTimer = null;
  var signals = {};           // code -> 扫描信号（来自 CLScanner 持久化缓存）
  var scanBusy = false;
  var trackMap = {};          // code -> 追踪记录（CLTrack 持久化，1.6.0 缠论追踪）
  var extraOn = true;         // 「额外」显隐：追踪价位线 + 图上短文案
  var EXTRA_KEY = 'chanlens.extra.v1';

  /** 状态栏输出：panel 在「同步回调」场景（如测试桩）下可能尚未赋值，统一在这里兜底 */
  function setStatus(msg, warn) { if (panel && panel.setStatus) panel.setStatus(msg, warn); }

  var PERIOD_LABEL = {};
  CLPanel.PERIODS.forEach(function (p) { PERIOD_LABEL[p.id] = p.label; });
  /* 各周期一根 K = 多少个交易日（A 股一日 4 小时）：信号徽标把 lag 根数换算成
     「N 个交易日前」——日线 1 根=1 日，60分 4 根=1 日，30分 8 根=1 日，以此类推。
     周/月线按平均交易日数换算（周 5 日、月 21 日），是近似值。
     ⚠ 必须覆盖 CLPanel.PERIODS 的全部周期 id——check_web 有断言盯着（漏了徽标
     就会静默退化成不带数字，1.9.7 及之前 60m 就是这样）。 */
  var BARS_PER_DAY = { '1m': 240, '5m': 48, '15m': 16, '30m': 8, '60m': 4,
                       daily: 1, weekly: 1 / 5, monthly: 1 / 21 };
  function lagToDays(sg) {
    return (sg.lag == null || !BARS_PER_DAY[sg.period]) ? null
      : Math.ceil(sg.lag / BARS_PER_DAY[sg.period]);
  }

  /* ------------------------------------------------ 与 background 通信（兜底用） */
  function send(msg) {
    return new Promise(function (resolve, reject) {
      var settled = false;
      var timer = setTimeout(function () {
        if (!settled) { settled = true; reject(new Error('background 响应超时')); }
      }, 8000);
      function done(reply) {
        if (settled) return;
        settled = true; clearTimeout(timer);
        var err = chrome.runtime.lastError && chrome.runtime.lastError.message;
        if (err) { reject(new Error(err)); return; }
        if (!reply) { reject(new Error('background 无响应')); return; }
        if (!reply.ok) { reject(new Error(reply.error || '未知错误')); return; }
        resolve(reply.data);
      }
      try {
        var pr = chrome.runtime.sendMessage(msg);
        if (pr && typeof pr.then === 'function') pr.then(done).catch(done);
        else chrome.runtime.sendMessage(msg, done);
      } catch (e) { clearTimeout(timer); settled = true; reject(e); }
    });
  }

  /** App 页面自身具备 host_permissions，直连优先，background 仅作兜底 */
  function searchSuggest(text) {
    return CLMarket.searchSuggest(text).catch(function () { return send({ type: 'CL_SEARCH', text: text }); });
  }
  function fetchName(code) {
    return CLMarket.fetchName(code).catch(function () { return send({ type: 'CL_QUOTE', code: code }); });
  }

  /* ------------------------------------------------------------------ 分类 */
  /**
   * 分类（文件夹）模型：
   *   cats[0] 固定是「未分类」(id='')，其余按新建顺序排列
   *   自选股只多了一个字段 cat = 分类 id，旧数据没有 cat 就落到「未分类」，向后兼容
   */
  var CAT_KEY = 'chanlens.watchcats.v1';
  var UNCAT = '';
  var cats = [];              // [{id, name, closed}]
  var activeCat = UNCAT;      // 「+自选」「批量导入」的默认落点
  var dragCode = null;
  var catSeq = 1;

  function ensureUncat() {
    if (!cats.length || cats[0].id !== UNCAT) cats.unshift({ id: UNCAT, name: '未分类', closed: false });
    cats[0].name = '未分类';
  }

  function loadCats(cb) {
    chrome.storage.local.get(CAT_KEY, function (box) {
      var arr = box && box[CAT_KEY];
      cats = Array.isArray(arr)
        ? arr.filter(function (c) { return c && typeof c === 'object' && c.id !== undefined; })
        : [];
      cats.forEach(function (c) {
        if (!c.name) c.name = '分类';
        var n = parseInt(String(c.id).replace(/^c/, ''), 10);
        if (n >= catSeq) catSeq = n + 1;
      });
      ensureUncat();
      cb && cb();
    });
  }

  function saveCats() {
    var box = {}; box[CAT_KEY] = cats;
    try { chrome.storage.local.set(box); } catch (e) { /* 忽略 */ }
  }

  function catName(id) {
    for (var i = 0; i < cats.length; i++) if (cats[i].id === (id || UNCAT)) return cats[i].name;
    return '未分类';
  }

  function itemsOf(id) {
    return watchlist.filter(function (w) { return (w.cat || UNCAT) === id; });
  }

  /** 分组顺序下的扁平列表：分组顺序 → 组内按加入顺序。Alt+↑/↓ 与批量删除都用它 */
  function orderedItems() {
    var out = [], seen = [];
    cats.forEach(function (c) {
      itemsOf(c.id).forEach(function (w) { out.push(w); seen.push(w); });
    });
    watchlist.forEach(function (w) { if (seen.indexOf(w) < 0) out.push(w); });  // cat 指向已删分类的兜底
    return out;
  }

  /* --------------------------------------------------------- 涨跌幅快照 */
  /** 批量拉自选最新涨跌幅；失败静默降级为逐只查询（复用名称反查接口） */
  function refreshQuotes() {
    var codes = watchlist.map(function (w) { return w.code; });
    if (!codes.length) { quotes = {}; renderWatchlist(); return Promise.resolve(); }
    return CLMarket.fetchQuotes(codes)
      .catch(function () {
        var out = {}, idx = 0, CONC = 4;
        function worker() {
          if (idx >= codes.length) return Promise.resolve();
          var c = codes[idx++];
          return fetchName(c)
            .then(function (q) { if (q) out[c] = { price: q.price, pct: q.pct }; })
            .catch(function () { /* 拿不到就不显示 */ })
            .then(worker);
        }
        var all = [];
        for (var k = 0; k < CONC; k++) all.push(worker());
        return Promise.all(all).then(function () { return out; });
      })
      .then(function (m) {
        if (m && Object.keys(m).length) { quotes = m; renderWatchlist(); checkTrackAlerts(); checkTimingAll(); }
      })
      .catch(function () { /* 静默：涨跌幅拿不到不影响主功能 */ });
  }

  function fmtPct(p) {
    if (p == null || !isFinite(p)) return '—';
    return (p > 0 ? '+' : '') + p.toFixed(2) + '%';
  }

  /* 价格格式化：≥100 两位小数（股票），<100 三位（ETF 常见毫级精度） */
  function fmtPrice(v) {
    if (v == null || !isFinite(v)) return '—';
    return v >= 100 ? v.toFixed(2) : v.toFixed(3);
  }

  /* 条件单价格：固定 2 位（2.0.0）。ATR 缓冲算出来的第 3、4 位挂不进单，
     显示和判定统一按 2 位 —— 口径唯一来源是 CLTrack.fmt2 / round2。 */
  function fmtCond(v) {
    return CLTrack.fmt2(v);
  }

  /* 轻提示：安卓壳走原生 Toast，PC 落状态栏 */
  function toast(msg) {
    if (window.CLMobile && window.CLMobile.toast) window.CLMobile.toast(msg);
    else setStatus(msg);
  }

  /* ------------------------------------------------- 缠论信号扫描（周期可选） */
  var SCAN = { period: 'daily', limit: 200, maxLag: 10, freshMs: 30 * 60 * 1000 };
  var LEVEL_CN = { 1: '一', 2: '二', 3: '三' };
  var TRACK_LIMIT = 800;    // 追踪现算时的取数根数：与看图一致，笔/中枢才对得上
  /* 1.8.0 心法定盘：日线定方向、30 分定时机。追踪不再跟随主图级别 ——
     级别一跟人走，「换级别重追」「看不到原来的卡」这类问题全都是它派生的。
     1.9.12：级别从「恒日线」放宽为「设置面板可选」，这里只是默认值，
     实际值由「周期选择-追踪周期」驱动（syncTrackPeriod 是唯一同步点）。
     已追踪的记录自带 rec.period，不受此设置影响 —— 覆盖式重追即可换级。 */
  var TRACK_PERIOD = 'daily';
  var TIMING_PERIOD = '30m';
  var TIMING_FRESH_MS = 2 * 60 * 1000;   // 30 分时机检查的间隔抑制（数据源另有 45s 缓存）
  var sigCache = {};        // '<period>|<code>' -> 追踪现算出来的信号（不污染扫描缓存）

  var scanBtnEl = document.getElementById('scanBtn');

  /* 2026-10-24 手册：级别只认 日线/60分/30分（旧的 15m/周线 不再可选） */
  var TRADE_PERIODS = { '30m': 1, '60m': 1, 'daily': 1 };

  /** 扫描周期在设置面板「周期选择」分组里改，这里是唯一同步点 */
  function syncScanPeriod(params) {
    var p = (params && params.scanPeriod) || null;
    if (!p || !TRADE_PERIODS[p] || p === SCAN.period) return;
    SCAN.period = p;
    if (scanBtnEl) scanBtnEl.title = '扫描自选列表最新 ' + (PERIOD_LABEL[p] || p) +
                                    ' 缠论信号（Shift+点击强制重扫）';
    loadScanCache();   // 只读该周期缓存，零请求
  }

  /** 追踪周期在设置面板「周期选择」分组里改，这里是唯一同步点。
   *  只影响之后新建的追踪卡；已追踪的记录自带 rec.period，不回改。 */
  function syncTrackPeriod(params) {
    var p = (params && params.trackPeriod) || null;
    if (!p || !TRADE_PERIODS[p] || p === TRACK_PERIOD) return;
    TRACK_PERIOD = p;
  }

  /** 数据源在设置面板「数据」分组里改，这里是唯一同步点 */
  function syncDataSource(params) {
    if (!CLMarket.setSource) return false;
    var want = (params && params.dataSource) || 'auto';
    if (want === CLMarket.getSource()) return false;
    CLMarket.setSource(want);
    return true;                       // 变了 → 需要丢掉缓存重新取数
  }

  function loadScanCache() {
    return CLScanner.loadFor(SCAN.period).then(function (items) {
      signals = items || {};
      renderWatchlist();
      return signals;
    }).catch(function () { return {}; });
  }

  /** force=true 忽略「30 分钟内已扫过」的缓存，全部重扫 */
  function runScan(force) {
    if (scanBusy) { setStatus('正在扫描中，稍等…'); return; }
    var codes = watchlist.map(function (w) { return w.code; });
    if (!codes.length) { setStatus('自选列表是空的，先加几只'); return; }
    scanBusy = true;
    if (force) {
      /* Shift+扫信号 = 强制：信号缓存（scan 内部）之外，请求缓存也一起作废，
         非交易时段的长 TTL 缓存同样不豁免 —— 「强制」必须真的重新拉。 */
      try { CLDataSource.clearCache(); } catch (e) { /* 预览环境没有该模块 */ }
      setStatus('已清除行情缓存，正在强制重扫…');
    }
    if (scanBtnEl) { scanBtnEl.textContent = '扫描中…'; scanBtnEl.style.opacity = '.6'; }
    var st = panel ? panel.getState() : {};
    var done = 0, found = 0, skipped = 0;
    CLScanner.scan(codes, {
      period: SCAN.period, limit: SCAN.limit, maxLag: SCAN.maxLag, freshMs: SCAN.freshMs,
      params: st.params || {}, adjust: st.adjust == null ? 1 : st.adjust,
      concurrency: 3, force: !!force,
      onResult: function (code, sig) {          // 出一个渲染一个，不等全部跑完
        signals[code] = sig;
        if (sig && !sig.none) found++;
        renderWatchlist();
      },
      onProgress: function (d, total, skip) {
        done = d; skipped = skip;
        setStatus('扫描 ' + SCAN.period + ' 缠论信号：' + d + '/' + total +
                  (skip ? '，缓存跳过 ' + skip + ' 只' : ''));
      }
    }).then(function (all) {
      signals = all;
      renderWatchlist();
      var n = Object.keys(all).filter(function (c) { return all[c] && !all[c].none; }).length;
      setStatus('扫描完成（' + SCAN.period + ' · 每只 ' + SCAN.limit + ' 根）：共 ' +
                Object.keys(all).length + ' 只，其中 ' + n + ' 只有信号。' +
                (skipped ? '（缓存跳过 ' + skipped + ' 只，Shift+点击可强制重扫）' : ''));
    }).catch(function (e) {
      setStatus('扫描失败：' + (e && e.message || e), true);
    }).then(function () {
      scanBusy = false;
      if (scanBtnEl) { scanBtnEl.textContent = '扫信号'; scanBtnEl.style.opacity = ''; }
    });
  }

  /* scanBtnEl 的点击走 runAction('scan')（自选区按钮由 WATCH_ACTIONS 表渲染） */

  /* ------------------------------------------------- 分类名输入弹层（新建/重命名） */
  var catModalEl = document.getElementById('catModal');
  var catNameEl = document.getElementById('catName');
  var catHeadEl = document.getElementById('catModalHead');
  var catErrEl = document.getElementById('catErr');

  function askCatName(title, def, cb, excludeId) {
    catHeadEl.textContent = title;
    catNameEl.value = def || '';
    catErrEl.textContent = '';
    catModalEl.classList.remove('hidden');
    catNameEl.focus(); catNameEl.select();
    catNameEl.onkeydown = function (e) {
      if (e.key === 'Escape') { e.preventDefault(); finishCatName(null); }
      else if (e.key === 'Enter') { e.preventDefault(); confirmCatName(); }
    };
    function finish(v) {
      catModalEl.classList.add('hidden');
      catNameEl.onkeydown = null;
      cb && cb(v);
    }
    catNameEl._finish = finish;
    catNameEl._exclude = excludeId;
  }
  function finishCatName(v) { catNameEl._finish && catNameEl._finish(v); }
  function confirmCatName() {
    var v = (catNameEl.value || '').trim();
    if (!v) { catErrEl.textContent = '名字不能为空'; return; }
    var ex = catNameEl._exclude;
    var dup = cats.some(function (c) { return c.id !== ex && c.id !== UNCAT && c.name === v; });
    if (dup) { catErrEl.textContent = '已有同名分类'; return; }
    finishCatName(v);
  }
  if (catModalEl) {
    document.getElementById('catOk').addEventListener('click', confirmCatName);
    document.getElementById('catCancel').addEventListener('click', function () { finishCatName(null); });
    catModalEl.addEventListener('click', function (e) { if (e.target === catModalEl) finishCatName(null); });
  }

  function newCat(then) {
    askCatName('新建分类', '', function (name) {
      if (!name) return;
      var c = { id: 'c' + (catSeq++), name: name, closed: false };
      cats.push(c);
      saveCats(); renderWatchlist();
      then && then(c.id);
    });
  }

  function renameCat(id) {
    var c = null;
    for (var i = 0; i < cats.length; i++) if (cats[i].id === id) c = cats[i];
    if (!c || c.id === UNCAT) return;
    askCatName('重命名分类', c.name, function (name) {
      if (!name) return;
      c.name = name;
      saveCats(); renderWatchlist();
    }, c.id);
  }

  function dropCat(id) {
    var c = null, idx = -1;
    for (var i = 0; i < cats.length; i++) if (cats[i].id === id) { c = cats[i]; idx = i; }
    if (!c || c.id === UNCAT) return;
    var n = itemsOf(id).length;
    if (!window.confirm('删除分类「' + c.name + '」？' + (n ? '其中 ' + n + ' 只标的会移到「未分类」，' : '') + '标的本身不会删除。')) return;
    watchlist.forEach(function (w) { if ((w.cat || UNCAT) === id) w.cat = UNCAT; });
    cats.splice(idx, 1);
    if (activeCat === id) activeCat = UNCAT;
    saveCats(); saveWatchlist(); renderWatchlist();
    setStatus('已删除分类「' + c.name + '」');
  }

  function moveTo(code, id) {
    var w = null;
    for (var i = 0; i < watchlist.length; i++) if (watchlist[i].code === code) w = watchlist[i];
    if (!w) return;
    w.cat = id;
    saveWatchlist(); renderWatchlist();
    setStatus('已把 ' + (w.name || w.code) + ' 移到「' + catName(id) + '」');
  }

  function delOne(code) {
    var w = null, idx = -1;
    for (var i = 0; i < watchlist.length; i++) if (watchlist[i].code === code) { w = watchlist[i]; idx = i; }
    if (!w) return;
    watchlist.splice(idx, 1);
    saveWatchlist(); renderWatchlist();
    setStatus('已从自选删除 ' + (w.name || w.code));
  }

  /* ---------------------------------------------------------- 复制代码到剪贴板
   * 需求：从自选分类里把代码拿出来（导入 → 分析 → 复制走 → 删除）。
   * 格式固定为「纯代码、一行一个」，可直接粘回「批量导入」或别的软件。
   * 扩展页是 secure context，有用户手势时 clipboard.writeText 一般直接成功；
   * 被拒时退回 execCommand，两条都失败才报错，不静默假成功。 */
  function copyCodes(codes, msg, onDone) {
    var list = (codes || []).filter(Boolean);
    if (!list.length) return false;
    var text = list.join('\n');
    var report = function (ok) {
      if (onDone) onDone(ok, list.length);
      else panel.setStatus(ok ? (msg || ('已复制 ' + list.length + ' 只代码')) : '复制失败：浏览器拒绝了剪贴板写入');
    };
    var fallback = function () {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      report(ok);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { report(true); }, fallback);
    } else fallback();
    return true;
  }

  /* ------------------------------------------------------------- 右键菜单 */
  var ctxEl = document.getElementById('ctxMenu');
  function showCtx(e, entries) {
    ctxEl.innerHTML = '';
    entries.forEach(function (en) {
      if (en.sep) { var s = document.createElement('div'); s.className = 'app-ctx-sep'; ctxEl.appendChild(s); return; }
      var d = document.createElement('div');
      d.className = 'app-ctx-item' + (en.danger ? ' danger' : '') + (en.disabled ? ' disabled' : '');
      d.textContent = en.label;
      if (!en.disabled) d.addEventListener('click', function () { hideCtx(); en.fn && en.fn(); });
      ctxEl.appendChild(d);
    });
    ctxEl.classList.remove('hidden');
    ctxEl.style.left = e.clientX + 'px';
    ctxEl.style.top = e.clientY + 'px';
    var r = ctxEl.getBoundingClientRect();
    if (r.right > window.innerWidth) ctxEl.style.left = Math.max(2, window.innerWidth - r.width - 4) + 'px';
    if (r.bottom > window.innerHeight) ctxEl.style.top = Math.max(2, window.innerHeight - r.height - 4) + 'px';
  }
  function hideCtx() { if (ctxEl) ctxEl.classList.add('hidden'); }
  document.addEventListener('mousedown', function (e) { if (ctxEl && !ctxEl.contains(e.target)) hideCtx(); });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape') hideCtx(); });
  window.addEventListener('resize', hideCtx);

  /* ------------------------------------------------------------------ 自选股 */
  function loadAll(cb) { loadCats(function () { loadWatchlist(cb); }); }

  function loadWatchlist(cb) {
    chrome.storage.local.get(WL_KEY, function (box) {
      var arr = box && box[WL_KEY];
      watchlist = Array.isArray(arr) ? arr.filter(function (x) { return x && x.code; }) : [];
      watchlist.forEach(function (w) { if (w.cat === undefined) w.cat = UNCAT; });
      cb && cb();
    });
  }

  function saveWatchlist() {
    var box = {}; box[WL_KEY] = watchlist;
    try { chrome.storage.local.set(box); } catch (e) { /* 忽略 */ }
  }

  function renderWatchlist() {
    updateAddBtn();           // 按钮 +/− 状态跟列表与当前标的走，空列表早退前也要刷
    /* 2.6.1：列表本身就是滚动容器（.app-list{overflow:auto}），清空子节点会把
       scrollTop 夹回 0。2.6.0 起 syncTrackStates 每轮（10 分钟）都重绘一次，
       不加这一句，用户滚着列表看下半屏时会突然被弹回顶部。 */
    var keepTop = listEl.scrollTop;
    listEl.innerHTML = '';
    if (!watchlist.length) {
      var empty = document.createElement('li');
      empty.className = 'empty';
      empty.textContent = '还没有自选股';
      listEl.appendChild(empty);
      return;
    }

    cats.forEach(function (c) {
      var items = itemsOf(c.id);

      /* ---- 分组头：点击折叠/展开并设为默认落点，右键重命名/删除，可接收拖拽 ---- */
      var gh = document.createElement('li');
      gh.className = 'grp' + (c.closed ? ' closed' : '') + (c.id === activeCat ? ' grp-active' : '');
      gh.title = '点击折叠/展开；高亮表示「+自选」「批量导入」默认加到这个分类';
      var caret = document.createElement('span');
      caret.className = 'grp-caret';
      caret.textContent = c.closed ? '▸' : '▾';
      var gnm = document.createElement('span');
      gnm.className = 'grp-name';
      gnm.textContent = c.name;
      var gct = document.createElement('span');
      gct.className = 'grp-count';
      gct.textContent = items.length;
      gh.appendChild(caret); gh.appendChild(gnm); gh.appendChild(gct);

      gh.addEventListener('click', function () {
        c.closed = !c.closed;
        activeCat = c.id;
        saveCats(); renderWatchlist();
      });
      gh.addEventListener('contextmenu', function (e) {
        e.preventDefault();
        var ents = [
          { label: '复制该分类代码（' + items.length + ' 只）', disabled: !items.length,
            fn: function () {
              copyCodes(items.map(function (w) { return w.code; }),
                        '已复制「' + c.name + '」' + items.length + ' 只代码');
            } },
          { sep: true },
          { label: '新建分类…', fn: function () { newCat(); } }
        ];
        if (c.id !== UNCAT) {
          ents.push({ label: '重命名…', fn: function () { renameCat(c.id); } });
          ents.push({ label: '删除分类', danger: true, fn: function () { dropCat(c.id); } });
        } else {
          ents.push({ label: '「未分类」不可改名/删除', disabled: true });
        }
        ents.push({ sep: true });
        ents.push({ label: c.closed ? '展开' : '折叠', fn: function () { c.closed = !c.closed; saveCats(); renderWatchlist(); } });
        ents.push({ label: '设为默认落点', disabled: c.id === activeCat, fn: function () { activeCat = c.id; renderWatchlist(); } });
        showCtx(e, ents);
      });
      gh.addEventListener('dragover', function (e) { e.preventDefault(); gh.classList.add('drop'); });
      gh.addEventListener('dragleave', function () { gh.classList.remove('drop'); });
      gh.addEventListener('drop', function (e) {
        e.preventDefault();
        gh.classList.remove('drop');
        var code = (e.dataTransfer && e.dataTransfer.getData('text/plain')) || dragCode;
        if (code) moveTo(code, c.id);
      });
      listEl.appendChild(gh);

      if (c.closed) return;

      /* ---- 组内标的 ---- */
      items.forEach(function (item) {
        var li = document.createElement('li');
        li.className = 'item' + (item.code === current.code ? ' active' : '');
        li.draggable = true;
        var top = document.createElement('span');
        top.className = 'top';
        var nm = document.createElement('span');
        nm.className = 'nm';
        nm.textContent = item.name || item.code;
        top.appendChild(nm);

        var sg = signals[item.code];
        if (sg && !sg.none) {
          var badge = document.createElement('span');
          /* 2026-10-24 手册：信号没有预测力；三买止损距离最大（5.9%），看着安全其实风险最大。
             prime 高亮保留（三买仍是合用户打法的参照），但文案不再说「有统计优势」。 */
          var prime = sg.level === 3 && sg.type > 0;
          badge.className = 'sig ' + (sg.type > 0 ? 'buy' : 'sell') +
            (sg.confirmed ? '' : ' fresh') + (prime ? ' prime' : '');
          /* 徽标尾缀数字 = 滞后交易日数（"三买5" = 5 个交易日前的三买），
             一眼看出新旧；精确根数在 title 里 */
          var lagDays = lagToDays(sg);
          badge.textContent = (LEVEL_CN[sg.level] || sg.level) + (sg.type > 0 ? '买' : '卖') +
                              (lagDays != null ? lagDays : '');
          badge.title = (PERIOD_LABEL[sg.period] || sg.period || '') + '：' + (sg.note || '') +
                        (prime ? '\n★ 三买：止损距离中位 5.9%（一二买 3.0%/4.2%），别因离中枢近加仓'
                               : (sg.type > 0 ? '\n参考：信号无预测力，只作结构参照' : '')) +
                        '\n信号成立 K：' + (sg.t || sg.readyK) + '（滞后 ' + sg.lag + ' 根' +
                        (lagDays != null && BARS_PER_DAY[sg.period] !== 1 ? ' ≈ ' + lagDays + ' 个交易日' : '') + '）' +
                        (sg.ratio != null ? '\n背驰力度比：' + sg.ratio.toFixed(2) : '') +
                        '\n标记价：' + sg.price + (sg.confirmed ? '' : '\n未确认：分型右侧可能修订');
          top.appendChild(badge);
        }

        // 追踪徽标（1.6.0）：长按列表项可查看计划/取消；2.1.0 起含等待态
        var tr = trackMap[item.code];
        var trCand = (tr && tr.cand && tr.cand.live) ? tr.cand : null;
        if (tr) {
          var tb = document.createElement('span');
          tb.className = 'sig track' + (tr.pending ? ' pending' : '') +
                         (tr.pending && trCand ? ' cand' : '');
          tb.textContent = tr.pending
            ? (trCand ? '回抽中' : '待信号')
            : (tr.dir > 0 ? '追多' : '追空');
          tb.title = tr.pending
            ? (trCand
                ? '追踪中 · ' + (CLTrack.PERIOD_CN[tr.period] || tr.period) + ' 回抽中\n' +
                  (LEVEL_CN[trCand.level] || trCand.level) + (trCand.type > 0 ? '买' : '卖') +
                  '候选 · 作废线 ' + fmtPrice(trCand.invalid) +
                  '（' + trCand.invalidRule + '）\n挂单参考 ' +
                  fmtPrice(trCand.refs[0]) + ' / ' + fmtPrice(trCand.refs[1])
                : '追踪中 · 等 ' + (CLTrack.PERIOD_CN[tr.period] || tr.period) +
                  ' 买卖点\n出现后自动生成作战卡并推送通知')
            : (tr.dir > 0 ? '做多 ▲' : '做空 ▼') + ' · ' +
              (CLTrack.PERIOD_CN[tr.period] || tr.period) + '\n' +
              (tr.lines || []).join('\n');
          top.appendChild(tb);
        }

        var cd = document.createElement('span');
        cd.className = 'cd';
        cd.textContent = item.code;
        var row = document.createElement('span');
        row.className = 'row';
        row.appendChild(cd);
        var pc = document.createElement('span');
        var pct = quotes[item.code] ? quotes[item.code].pct : null;
        pc.className = 'pc' + (pct == null || !isFinite(pct) ? ' flat'
                              : pct > 0 ? ' up' : pct < 0 ? ' down' : ' flat');
        pc.textContent = fmtPct(pct);
        pc.title = '最新日K涨跌幅（打开时拉取，10 分钟兜底刷新；看图直接刷新页面）';
        row.appendChild(pc);
        li.appendChild(top); li.appendChild(row);
        li.addEventListener('click', function () { setCurrent(item.code, item.name); });
        li.addEventListener('dragstart', function (e) {
          dragCode = item.code;
          li.classList.add('dragging');
          if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', item.code); }
        });
        li.addEventListener('dragend', function () { dragCode = null; li.classList.remove('dragging'); });

        // 手机长按 = 右键：mobile/cats.js 已把列表项长按合成为 contextmenu，
        // 这里只管菜单内容（追踪条目置顶，分类/删除沿用），两端一份逻辑。
        li.addEventListener('contextmenu', function (e) {
          e.preventDefault();
          openItemMenu(item, e.clientX, e.clientY);
        });
        listEl.appendChild(li);
      });
    });
    listEl.scrollTop = keepTop;   // 2.6.1：重绘后还原滚动位置
  }

  /* ------------------------------------------------------------ 批量删除 */
  var delModalEl = document.getElementById('delModal');
  var delListEl = document.getElementById('delList');
  var delStatEl = document.getElementById('delStat');
  var delToggleEl = document.getElementById('delToggle');

  function pickedCodes() {
    var out = [];
    delListEl.querySelectorAll('input[type=checkbox]').forEach(function (ck) {
      if (ck.checked) out.push(ck.value);
    });
    return out;
  }

  function syncDelStat() {
    var n = pickedCodes().length, total = delListEl.querySelectorAll('input').length;
    delStatEl.textContent = '已选 ' + n + ' / 共 ' + total + ' 只';
    delToggleEl.textContent = (n === total && total > 0) ? '全不选' : '全选';
  }

  function openDel() {
    if (!watchlist.length) { panel.setStatus('自选股列表是空的'); return; }
    delListEl.innerHTML = '';
    orderedItems().forEach(function (w) {
      var lab = document.createElement('label');
      var ck = document.createElement('input');
      ck.type = 'checkbox'; ck.value = w.code; ck.checked = true;
      ck.addEventListener('change', syncDelStat);
      var nm = document.createElement('span'); nm.textContent = w.name || w.code;
      var ct = document.createElement('span'); ct.className = 'cat'; ct.textContent = catName(w.cat);
      var cd = document.createElement('span'); cd.className = 'code'; cd.textContent = w.code;
      lab.appendChild(ck); lab.appendChild(nm); lab.appendChild(ct); lab.appendChild(cd);
      delListEl.appendChild(lab);
    });
    buildDelCats();
    syncDelStat();
    delModalEl.classList.remove('hidden');
    var first = delListEl.querySelector('input');
    if (first) first.focus();
  }

  /** 「按分类快选」：点分类 chip = 只勾该类（再点同一个恢复全选）。
   *  只动勾选，确认删除仍走 doDelete —— 删的是自选，cats 本身一个不动，
   *  删空了的分类保留（删除分类是「分类管理」里的独立功能）。 */
  function buildDelCats() {
    var row = document.getElementById('delCatRow');
    if (!row) return;
    row.innerHTML = '';
    var setChecked = function (fn) {
      delListEl.querySelectorAll('input[type=checkbox]').forEach(function (ck) {
        ck.checked = !!fn(ck.value);
      });
      syncDelStat();
    };
    var add = function (label, pickFn, onFn) {
      var s = document.createElement('span');
      s.className = 'app-dcat';
      s.textContent = label;
      s.addEventListener('click', function () {
        var already = onFn && onFn();
        setChecked(already ? function () { return true; } : pickFn);
      });
      row.appendChild(s);
    };
    add('全部', function () { return true; });
    cats.forEach(function (c) {
      var items = itemsOf(c.id);
      if (!items.length) return;           // 空分类没有可删的，不显示
      var codes = {}; items.forEach(function (w) { codes[w.code] = 1; });
      add(c.name + ' ' + items.length,
          function (code) { return !!codes[code]; },
          function () {
            var picked = pickedCodes();
            return picked.length === items.length &&
                   picked.every(function (code) { return codes[code]; });
          });
    });
  }

  function closeDel() { delModalEl.classList.add('hidden'); }

  function doDelete() {
    var kill = pickedCodes();
    if (!kill.length) { delStatEl.textContent = '没有勾选任何标的'; return; }
    var map = {}; kill.forEach(function (c) { map[c] = 1; });
    var cnt = 0;
    watchlist = watchlist.filter(function (w) { if (map[w.code]) { cnt++; return false; } return true; });
    closeDel();
    saveWatchlist(); renderWatchlist();
    panel.setStatus('已删除 ' + cnt + ' 只自选股');
  }

  {
    /* delBtn 的点击走 runAction('del')，这里只绑弹层内的按钮 */
    document.getElementById('delCancel').addEventListener('click', closeDel);
    document.getElementById('delOk').addEventListener('click', doDelete);
    /* 复制已选：只读勾选，不改自选数据，弹层保持打开（复制完还能继续删或取消）。
       安卓 assets 里没有 #delCopy，取不到就跳过，不抛错。 */
    var delCopyBtn = document.getElementById('delCopy');
    if (delCopyBtn) delCopyBtn.addEventListener('click', function () {
      var codes = pickedCodes();
      if (!codes.length) { delStatEl.textContent = '没有勾选任何标的'; return; }
      copyCodes(codes, null, function (ok, n) {
        delStatEl.textContent = ok ? ('已复制 ' + n + ' 只代码（一行一个）')
                                   : '复制失败：浏览器拒绝了剪贴板写入';
        setTimeout(function () { if (!delModalEl.classList.contains('hidden')) syncDelStat(); }, 1800);
      });
    });
    delToggleEl.addEventListener('click', function () {
      var all = delListEl.querySelectorAll('input');
      var n = pickedCodes().length;
      var on = n !== all.length;              // 全选 / 全不选 切换
      all.forEach(function (ck) { ck.checked = on; });
      syncDelStat();
    });
    delModalEl.addEventListener('click', function (e) { if (e.target === delModalEl) closeDel(); });
    document.addEventListener('keydown', function (e) {
      if (delModalEl.classList.contains('hidden')) return;
      if (e.key === 'Escape') closeDel();
      else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doDelete(); }
    });
  }

  function addToWatchlist(code, name) {
    if (!code) return;
    for (var i = 0; i < watchlist.length; i++) {
      if (watchlist[i].code === code) {
        if (name) watchlist[i].name = name;
        saveWatchlist(); renderWatchlist();
        return true;
      }
    }
    watchlist.push({ code: code, name: name || '' });
    saveWatchlist(); renderWatchlist();
    return true;
  }

  /* ------------------------------------------------------------ 批量导入 */
  /**
   * 解析粘贴文本：一行一个，或逗号/分号/空格分隔，支持前缀与混写名称
   *   600519 / SH600519 / sh.600519 / 600519 贵州茅台 / 000001,300750
   * @returns {{items:{code,name}[], bad:string[]}}
   */
  function parseCodes(text) {
    var items = [], bad = [], seen = {};
    String(text || '').split(/[\r\n,，;；、|]+/).forEach(function (seg) {
      var s = String(seg || '').trim();
      if (!s) return;
      // 一段里如果藏着多个代码（空格分隔），逐个取出
      var m = s.match(/\d{6}/g);
      if (!m) { bad.push(s); return; }
      m.forEach(function (code) {
        if (seen[code]) return;
        seen[code] = 1;
        items.push({ code: code, name: '' });
      });
      // 名称：最后一个代码之后的中文/字母部分
      if (m.length === 1) {
        var nm = s.replace(/\d{6}/, ' ')
                  .replace(/^(sh|sz|bj)[\.:\-]?/i, ' ')
                  .replace(/^[()\[\]（）"'·,:：\s]+|[()\[\]（）"'·,，:：\s]+$/g, '')
                  .trim();
        if (nm && nm.length <= 12) items[items.length - 1].name = nm;
      }
    });
    return { items: items, bad: bad };
  }

  /** 并发补全缺失名称，逐条刷新列表并写回 storage（否则重启后名称丢失） */
  function nameMissing(w) { return !w.name || w.name === w.code; }
  function resolveMissingNames(limit) {
    var queue = watchlist.filter(nameMissing).slice(0, limit || 40);
    if (!queue.length) return;
    var idx = 0, CONC = 4, dirty = false, done = 0;
    function flush() { if (dirty) { dirty = false; saveWatchlist(); } }
    function worker() {
      if (idx >= queue.length) { flush(); return Promise.resolve(); }
      var item = queue[idx++];
      return fetchName(item.code)
        .then(function (q) {
          if (q && q.name) { item.name = q.name; dirty = true; renderWatchlist(); }
        })
        .catch(function () { /* 拿不到名字不影响 */ })
        .then(function () { if (++done % 8 === 0) flush(); return worker(); });
    }
    for (var k = 0; k < CONC; k++) worker();
  }

  function importBulk(items, cat) {
    var added = 0, updated = 0;
    var to = (cat === undefined || cat === null) ? activeCat : cat;
    items.forEach(function (it) {
      var hit = null;
      for (var i = 0; i < watchlist.length; i++) if (watchlist[i].code === it.code) hit = watchlist[i];
      if (hit) {
        if (it.name && !hit.name) { hit.name = it.name; updated++; }
        if (to && !hit.cat) hit.cat = to;
        return;
      }
      watchlist.push({ code: it.code, name: it.name || '', cat: to });
      added++;
    });
    saveWatchlist();
    renderWatchlist();
    resolveMissingNames(40);
    refreshQuotes();
    return { added: added, updated: updated };
  }

  /* ---------------------------------------------------------------- 当前标的 */
  function setCurrent(code, name) {
    code = String(code || '').trim();
    if (!/^\d{6}$/.test(code)) return;
    current.code = code;
    current.name = name || '';
    /* 1.9.9：不清 datasets —— 多槽按 code|period 键，换股不串数据，
       切回来看过的股直接命中（这正是多槽缓存的目的）。
       整体清空只留给「重算」/换源/改复权那些真正换数据的操作。 */
    renderWatchlist();
    updateHeader();
    if (!current.name) {
      /* 1.9.14：先查自选列表本地取名 —— 通知跳转/URL 直达的股大概率在自选里，
         名字早已写回本地存储，零请求立即显示（网络取名在部分机器上会被拦） */
      for (var i = 0; i < watchlist.length; i++) {
        if (watchlist[i].code === code && watchlist[i].name) {
          current.name = watchlist[i].name;
          updateHeader();
          break;
        }
      }
    }
    if (!current.name) {
      fetchName(code)
        .then(function (q) { if (q && q.name) { current.name = q.name; updateHeader(); renderWatchlist(); } })
        .catch(function () { updateHeader(); /* 名字拿不到不影响看图 */ });
    }
    rebuild();
  }

  function updateHeader() {
    curNameEl.textContent = current.name || (current.code ? '（未取名）' : '未选择标的');
    curCodeEl.textContent = current.code || '';
  }

  /* ------------------------------------------------------------------ 图表区 */
  /* 2.5.1：三图 → 两图。第三张（次次级）删掉 —— 三块同屏每块太矮，看不完也看不过来。
     安卓壳本来就只有一张（mobile/patch.js 把 chartCount 设成 1），不受影响。 */
  var CHART_COUNT = 2;
  function chartHeights() {
    var vh = Math.max(520, window.innerHeight || 720);
    var avail = Math.max(320, vh - 190);
    return [Math.round(avail * 0.55), Math.round(avail * 0.45)];
  }

  async function loadPeriod(period) {
    if (!period) return null;
    var hit = datasets[dsKey(current.code, period)];
    if (hit) return hit;                       // 多槽命中：换股/切周期切回来零请求零重算
    var st = panel.getState();
    var data = await CLDataSource.getKlines(current.code, period, 800, st.adjust);
    CLDataSource.withTimestamps(data);
    dsPut(current.code, period, data);
    return data;
  }

  /** 重取数据 + 重算 + 重建视图。
   *  opts.keepWindow: [{t0,t1}] —— 按第 j 张图恢复「切换前看到的那个时间窗」。
   *  只用于 K 线形态切换（1.9.7）：缠论K 与 普通K 的根数不同（含包处理后更少），
   *  所以记时间窗而不是第几根；renderer.setWindow 会夹进 minT/maxT 并保持跨度。
   *  换股 / 改参数 / 重算不传 —— 那些是换了标的或换了算法，回默认窗口才合理。 */
  async function rebuild(opts) {
    var st = panel.getState();
    var keepWin = opts && opts.keepWindow;
    try {
      if (!current.code) { panel.setStatus('请在顶栏输入代码或从自选股里选一只', true); return; }
      panel.setStatus('正在获取行情…');
      /* 2.5.1：只取前 CHART_COUNT 个级别。旧配置里可能还存着第三个周期，
         不截断会白发一次请求，也会让 stats 多算一格。 */
      var periods = (st.levels || []).slice(0, CHART_COUNT).filter(Boolean);
      if (!periods.length) { panel.setStatus('请至少选择一个周期', true); return; }

      var loaded = [];
      for (var i = 0; i < periods.length; i++) {
        var d = await loadPeriod(periods[i]);
        if (d) loaded.push(d);
      }
      if (!loaded.length) throw new Error('没有拿到任何行情数据');

      panel.setSub((loaded[0].name || current.name || '') + ' ' + current.code);

      views = [];
      var canvases = panel.activeCanvases().map(function (h) { return h.canvas; });
      var stats = [];
      for (var j = 0; j < loaded.length && j < canvases.length; j++) {
        var data = loaded[j];
        var res = ChanEngine.analyze(data.klines, st.params);
        var shown = st.params.klineMode === 'merged'
          ? CLMergedView.build(data.klines, res)      // 缠论K线（含包处理后），判定不变
          : { klines: data.klines, result: res };
        var view = CLRenderer.create(canvases[j], {
          defaultBars: j === 0 ? 160 : 320,
          layers: st.layers,
          onZoom: onZoom,
          onPan: onPan,
          onNoteTap: onNoteTap
        });
        view.setData({ klines: shown.klines, period: data.period, code: data.code, name: data.name,
                       result: shown.result, mergedBars: st.params.klineMode === 'merged',
                       /* 纵轴常显最新价（2.3.0）：取原始 K 线的收盘/涨幅 ——
                          缠K 视图的 klines 是合并后的，开收盘是拼的 */
                       lastClose: data.klines.length ? data.klines[data.klines.length - 1].c : null,
                       lastPct: data.klines.length ? data.klines[data.klines.length - 1].pct : null });
        // setData 里只在 window 为空时才给默认窗口（末尾 N 根），
        // 所以恢复要放在它之后；setWindow 自己会 clamp 到 minT/maxT
        if (keepWin && keepWin[j]) {
          view.setWindow(keepWin[j]);
          // 打标记：mark.js 的「标记不在窗口就自动挪过去」只该在换数据
          // （切周期/换股）时生效；切 K 线形态是同一段行情换画法，别挪
          view.__clKeepWindow = true;
        }
        advanceTrackState(data, res);           // 动盈/条件单/时间单随新数据推进
        applyTrackToView(view);                 // 追踪价位线/短文案（额外）
        view.draw();
        views.push(view);
        stats.push(PERIOD_LABEL[data.period] + ' 笔' + res.bis.length +
                   ' / 段' + res.segs.length + ' / 中枢' + res.zhongshus.length +
                   ' / 背驰' + res.divergences.length + ' / 点' + res.points.length);
      }
      var srcName = CLMarket.sourceLabel ? CLMarket.sourceLabel(loaded[0].source)
                                         : (loaded[0].source === 'sina' ? '新浪财经' : '东方财富');
      // 末端从别的源补过时要说出来：否则用户看到「多出一根」会以为是乱跳
      var fix = loaded[0].tailFix;
      var fixNote = '';
      if (fix) {
        var nm = function (id) { return CLMarket.sourceLabel ? CLMarket.sourceLabel(id) : id; };
        fixNote = fix.rejected
          ? '（' + nm(fix.from) + ' 末尾落后，但 ' + nm(fix.to) + ' 数据基准对不上，未追加）'
          : fix.gap
          ? '（缺口超过 ' + (CLMarket.TAIL_PROBE_N || 30) + ' 根，未自动补；点「重算」强刷）'
          : '（' + nm(fix.from) + ' 未更新，已从 ' + nm(fix.to) + ' 补 ' + fix.n + ' 根）';
      }
      /* 1.8.0 追踪不跟主图级别（1.9.12 起级别可选，但记录自持 rec.period）。
         切到别的级别看盘时价位线不画，不明说会以为追踪丢了 ——
         状态栏念一句它属于哪个级别。 */
      var tp = trackMap[current.code];
      var trackNote = (tp && tp.period !== periods[0])
        ? '　|　追踪：' + (CLTrack.PERIOD_CN[tp.period] || tp.period) +
          '级别（价位线在该级别图）' : '';
      var flushNote = (opts && opts.note) ? '　|　' + opts.note : '';
      panel.setStatus(stats.join('　|　') + trackNote + flushNote +
                      '\n滚轮缩放 · 拖拽平移 · 「全览」看全部 · 两图联动按同比缩放 · 数据来源 ' +
                      srcName + fixNote);
      // 追踪动态盯梢：图表重算后顺手核对一次（列表侧由行情刷新触发）
      var lastKs = loaded[0].klines;
      if (lastKs && lastKs.length) checkTrackAlerts(lastKs[lastKs.length - 1].c);
      checkTimingAll();   // 30 分时机顺带查一轮（内部有间隔抑制）
    } catch (e) {
      panel.setStatus('出错：' + (e && e.message || e), true);
    }
  }

  /* ------------------------------------------------------------ 缠论追踪（1.6.0 → 2026-10-24）
   * 追踪记录 trackMap[code] → { dir, period, level/type/note, markK, startK, entry,
   * stop, stopRule, condStop, atr20, trail, timerN, bars, started, lines, timing,
   * createdAt, alertedStop, alertedTimer, timingCheckedAt }。
   * 图上的价位线（失效/动盈/条件单）+ 短文案都属「额外」，extraOn 控制。
   *
   * 2026-10-24 手册重写后口径：
   *   出场三层 = 条件单（失效位/动盈 ∓ 0.5×ATR20，唯一必做）/ 时间单（N 根未启动
   *   减半，N=最近 3 中枢均长×1.5）/ 卖点信号（可选，仅提示）。目标位已移除。
   *
   * 1.8.0 两条硬性规则仍有效：
   *   ① 级别不跟主图（1.9.12 起由「周期选择-追踪周期」决定，默认日线），
   *      30 分同向信号记入 rec.timing 只作参考；
   *   ② 方向 = 信号自带（买点做多 / 卖点做空），不再让用户选看多还是看空。
   * 跟踪推进走 CLScanner.refsFor（只认方向），不依赖 pickSignal —— 本级别转出
   * 反向信号时（多头持仓后出顶背驰），跟踪线照常推进，不会冻结。 */

  /** 同步取该级别下的信号。优先级：
   *   ① 当前已加载的图数据（零请求，和画面上画的笔/中枢完全一套）
   *   ② 本次会话现算过的（ensureSignal 缓存）
   *   ③ 扫描缓存 —— 只在还新鲜（freshMs 内）时用，过期的不拿来凑数
   *   都没有 → null，交给 ensureSignal 现拉一次。 */
  /** 给信号补 ATR20（条件单触发价用）。取不到就留空，文案会退化成口径说明。 */
  function withAtr(sig, ks) {
    if (sig && ks && ks.length && window.CLIndicators && window.CLIndicators.atr) {
      try { sig.atr20 = window.CLIndicators.atr(ks, 20); } catch (e) { sig.atr20 = null; }
    }
    return sig;
  }

  function signalOf(code, period) {
    var d = datasets[dsKey(code, period)];
    if (d && d.klines && d.klines.length) {
      var st = panel.getState();
      var res = ChanEngine.analyze(d.klines, st.params);
      var fromChart = CLScanner.pickSignal(d.klines, res, { maxLag: SCAN.maxLag });
      if (fromChart) return withAtr(fromChart, d.klines);
    }
    var c = sigCache[period + '|' + code];
    if (c) {
      if (!c.none) return c;
      /* 「无信号」不许永久缓存（2.6.2）：checkTimingAll 的本级别反向检查走
         ensureSignal → signalOf，若 none 永久驻留，读到的永远是建卡那一刻的结果，
         之后真出了反向买卖点也报不出来。超过 freshMs 就当没有，交给下面现拉。 */
      if (c.ts && (Date.now() - c.ts) < SCAN.freshMs) return null;
    }
    var s = signals[code];
    if (s && !s.none && s.period === period && s.ts && (Date.now() - s.ts) < SCAN.freshMs) return s;
    return null;
  }

  /** 取不到就现拉一次（与看图同根数，保证笔/中枢和画面一致），并缓存住。
   *  取数失败返回 { failed: true } —— 必须跟「这个级别真没信号」区分开，
   *  否则用户点「追踪」只看到一句「暂无买卖点」，会当成功能坏了。 */
  function ensureSignal(code, period) {
    var s = signalOf(code, period);
    if (s) return Promise.resolve(s);
    var st = panel.getState();
    return CLDataSource.getKlines(code, period, TRACK_LIMIT, st.adjust)
      .then(function (d) {
        CLDataSource.withTimestamps(d);
        var ks = (d && d.klines) || [];
        if (!ks.length) return { failed: true, empty: true };
        var res = ChanEngine.analyze(ks, st.params);
        var sig = CLScanner.pickSignal(ks, res, { maxLag: SCAN.maxLag });
        if (sig) { sig.ts = Date.now(); sig.period = period; withAtr(sig, ks); }
        sigCache[period + '|' + code] = sig || { none: true, period: period, ts: Date.now() };
        return sig;
      })
      .catch(function (e) { return { failed: true, err: (e && e.message) || String(e) }; });
  }

  function applyTrackToView(view) {
    view.planLines = null;
    view.planNote = null;
    view.planNote2 = null;
    view.planNoteBg = null;    // 2.1.1：等标签底色（等待态紫、已建卡深蓝）
    view.planNoteBg2 = null;
    if (!extraOn) return;
    var rec = trackMap[current.code];
    if (!rec || !view.data || view.data.period !== rec.period) return;
    /* 等待卡（2.1.0）：没有数字可画，但标签要跟作战卡同构两行 ——
       一行写「在追踪 / 等什么」，一行写「出现后会怎样」，
       底色改紫，扫一眼就知道这只票在追踪、只是还没建卡。 */
    if (rec.pending) {
      var cnd = (rec.cand && rec.cand.live) ? rec.cand : null;
      var pcn0 = CLTrack.PERIOD_CN[rec.period] || rec.period;
      if (cnd) {
        /* 回抽中（2.2.0）：和「纯等待」共用同一个两行标签结构，只换文案与底色。
           这里出现的都是结构价，没有一个数字是估的。 */
        var lv0 = LEVEL_CN[cnd.level] || cnd.level;
        var kind0 = lv0 + (cnd.type > 0 ? '买' : '卖');
        view.planNote = '⏳ 追踪中 ' + pcn0 + ' ｜ 回抽中 · ' + kind0 + '候选';
        view.planNote2 = '作废 ' + fmtPrice(cnd.invalid) + ' ｜ 挂单 ' +
                         fmtPrice(cnd.refs[0]) + ' / ' + fmtPrice(cnd.refs[1]);
        view.planNoteBg = '#8a5a1f';
        view.planNoteBg2 = '#a06a26';
        view.planLines = [
          { price: cnd.invalid, color: '#b02b2b', label: '作废' },
          { price: cnd.refs[0], color: '#8a4b00', label: '挂单1' },
          { price: cnd.refs[1], color: '#8a4b00', label: '挂单2' }
        ];
        return;
      }
      view.planNote = '⏳ 追踪中 ' + pcn0 + ' ｜ 等信号';
      view.planNote2 = '买点做多 / 卖点做空 · 出现即提醒';
      view.planNoteBg = '#5b3a8e';
      view.planNoteBg2 = '#6f4fa8';
      return;
    }
    var lines = [];
    /* 出场三层只剩两条价格线 + 失效的结构参照（手册 2026-10-24）：
       条件单 = 动作线（触发即离场）；动盈 = 触发价的上移基准；失效 = 结构参照。
       「目标 = 前高、到价减 1/3」已移除。 */
    if (rec.stop != null)
      lines.push({ price: rec.stop, color: '#b02b2b', label: '失效' });
    if (rec.trail != null)
      lines.push({ price: rec.trail, color: '#1e6e3c', label: '动盈' });
    if (rec.condStop != null)
      lines.push({ price: rec.condStop, color: '#8a4b00', label: '条件单',
                   priceText: fmtCond(rec.condStop) });
    if (lines.length) view.planLines = lines;
    /* 短文案要一屏放得下：级别+信号类型缩写，不塞完整 note。
       1.8.1：第一行写「参考」价（失效价图上已有红线，写出来是重复），
       点这一行直接开作战卡（renderer/touch.js 里做命中）。 */
    view.planNote = (rec.dir > 0 ? '▲多 ' : '▼空 ') +
      (CLTrack.PERIOD_CN[rec.period] || rec.period) + ' ' +
      (LEVEL_CN[rec.level] || rec.level) + (rec.type > 0 ? '买' : '卖') +
      (rec.entry != null ? ' ｜ 参考 ' + fmtPrice(rec.entry) : '');
    /* 第二行 = 状态行，所见即所做：主状态（动词导向）+ 修饰。
       2026-10-24 手册口径：离场只认条件单（失效位/动盈 ∓ 0.5×ATR20）；
       30 分同向信号与反向信号都只是「参考/仅提示」，不再出现「可进场」。 */
    var trig = rec.condStop != null ? rec.condStop : rec.stop;
    var main;
    if (rec.alertedStop && trig != null)
      main = '条件单已触发 ' + fmtCond(trig) + ' · 离场';
    else if (rec.alertedTimer)
      main = '时间单到期 · 减半' + (rec.started === false ? '（未启动）' : '');
    else
      main = '持有中 · 等条件单' + (trig != null ? ' ' + fmtCond(trig) : '（失效位待定）');
    var sfx = [];
    if (rec.reverse)
      sfx.push((CLTrack.PERIOD_CN[rec.period] || rec.period) + rec.reverse.note + ' · 仅提示');
    if (rec.timing) sfx.push('30分同向信号（参考）');
    if (rec.timingFail) sfx.push('30分反向信号 · 仅提示');
    if (rec.trail != null) sfx.push('动盈 ' + fmtPrice(rec.trail));
    if (rec.timerN != null && rec.bars != null) {
      /* 2.5.1：「X/N 已启动」用户读不懂 → 说人话：持了几根、上限几根 */
      var over = rec.bars > rec.timerN;
      sfx.push('已持' + rec.bars + '根' + (over ? '·超上限' + rec.timerN : '（上限' + rec.timerN + '）'));
    }
    if (rec.confirmed === false) sfx.push('未定型');
    view.planNote2 = main + (sfx.length ? ' ｜ ' + sfx.join(' ｜ ') : '');
  }

  function applyTrackToViews() {
    views.forEach(function (v) { applyTrackToView(v); v.draw(); });
  }

  /** 跟踪状态推进（2026-10-24 手册口径）：每次重算后用刚画出来的这份数据
   *  ① 动盈（移动止盈）只朝有利方向推进
   *  ② 条件单触发价 = (动盈已上移 ? 动盈 : 失效位) ∓ 0.5×ATR20
   *  ③ 时间单：N = 最近 3 中枢持续根数均值×1.5；bars = 建卡点之后走了几根；
   *     started = 之后是否朝有利方向走出 0.5×ATR20（走出即视为已启动）
   *  纯结构计算，不发新请求。
   *  2.6.0：调用点从「只由 rebuild 触发」扩为「rebuild + syncTrackStates 定时遍历」，
   *  锚点也从下标改成时间戳（见下面 resolveMarkK）。 */
  function advanceTrackState(data, res) {
    var rec = trackMap[data.code];
    if (!rec || rec.period !== data.period) return false;
    if (rec.pending) return false;   // 等待卡没有动盈/条件单可推进
    var ks = data.klines || [];
    var changed = false;
    /* 2.6.0：锚点从「下标」改成「时间戳」。
       推进用的窗口恒定 TRACK_LIMIT 根、随时间往后滑；窗口滑一根，rec.markK 指向的
       K 线就往回退一根。实测（26 只 ETF、30m、263 个建卡点、窗口恒 800 根）：
         · bars = ks.length-1-startK **100% 冻在建卡当天的数**（时间单永不到期）
         · markK 漂到窗口末尾 → refsFor 的「信号之后」过滤几乎筛掉所有笔 →
           动盈变 null，条件单退回失效位（看着像「动盈不动了」）
       有 markT 就每个窗口重新定位；老记录没有这个字段，仍按旧下标（宁可不给也不给错）。 */
    var markK = CLScanner.resolveMarkK(ks, rec.markT, rec.markK);
    var startK = markK;
    /* 信号那根已经滑出窗口（持有超过 TRACK_LIMIT 根）→ markK 只代表「窗口起点」。
       这种时候拿它回扫「有没有启动过」等于用一段不完整的行情下判断，
       保留上次算出的值（那时窗口还是完整的）。 */
    var slid = !!(rec.markT && CLScanner.idxOfT(ks, rec.markT) < 0);
    /* 动盈：refsFor 只认方向、不认信号 —— pickSignal 会随行情换靶子，
       跟着它走跟踪线就冻结了。1.8.0 起的口径，保留。 */
    var rr = CLScanner.refsFor(ks, res, rec.dir,
                               rec.entry != null ? rec.entry : null, markK);
    var trailMoved = CLTrack.advanceTrail(rec, rec.dir > 0 ? rr.trailLow : rr.trailHigh);
    if (trailMoved) changed = true;

    var atr20 = (window.CLIndicators && window.CLIndicators.atr)
      ? window.CLIndicators.atr(ks, 20) : null;
    if (atr20) rec.atr20 = atr20;
    /* trailMoved 决定「已触发」要不要重新允许提醒：只有动盈上移才算新价位，
       光 ATR 抖动不算（2.6.1，否则同一笔破位每轮都重报一次）。 */
    if (CLTrack.advanceCond(rec, atr20, trailMoved)) changed = true;

    var bars = startK != null ? Math.max(0, ks.length - 1 - startK) : null;
    /* 已持有根数是时间量，只能增不能减（2.6.1）：数据源偶尔少给几根、或信号刚滑出
       窗口（此时 markK=0，算出来的是窗口长度的下界），都不该让卡上的根数倒退。 */
    if (bars != null && rec.bars != null && bars < rec.bars) bars = rec.bars;
    var started = slid ? !!rec.started : false;
    if (!slid && startK != null && rec.entry != null && atr20) {
      var thr = rec.dir > 0 ? rec.entry + 0.5 * atr20 : rec.entry - 0.5 * atr20;
      for (var i = Math.max(0, startK); i < ks.length; i++) {
        var c = ks[i].c != null ? ks[i].c : ks[i].close;
        if (rec.dir > 0 ? c >= thr : c <= thr) { started = true; break; }
      }
    }
    /* N 在第一次算定后不再重算（2.6.1）：N 来自「最近 3 个中枢均长」，而中枢随窗口
       重算会变；2.6.0 起每 10 分钟算一次，318 张 30m 卡 × 前推 40 根里 N 变了 1230 次
       （变小 187 次），出现 2 次「上限自己降到已持根数以下」凭空报时间单到期。
       卡上第三句写的是当时的 N，就按那个 N 执行 —— 与失效位、入场价同为快照。 */
    var timerN = rec.timerN != null ? rec.timerN : CLTrack.timerN(res.zhongshus);
    if (CLTrack.advanceTimer(rec, { n: timerN, bars: bars, started: started }))
      changed = true;
    trackSyncAt[data.period + '|' + data.code] = Date.now();
    if (changed) CLTrack.save(trackMap);
    return changed;
  }

  /* ------------------------------------------------- 追踪状态独立推进（2.6.0）
   * 修的是「推进绑在打开那只股的图上」：原先唯一调用点是 rebuild()，
   * 于是同时追踪多只时，只有正在看的那只 condStop / 动盈 / 时间单计数会走，
   * 其他几只全冻在上次打开它们时的值 —— 时间单永远不到期，条件单阈值恒为旧值。
   * 现在按固定节奏遍历全部追踪股（不等任何图打开），判定逻辑一个字没动，
   * 只是把「谁触发推进」从 UI 事件换成调度。
   *
   * 节奏：正常 10 分钟一轮；**这一轮没有任何状态变化就退到 30 分钟**
   * （盘中大部分轮次是「还没出新 K 线」，没必要每 10 分钟去拉一遍）。
   * 只在 app 可见时跑；取数失败不写时间戳，下一轮自然重试。
   * 不读 sigCache：那儿的「无信号」是永久缓存，读它就永远等不到新结构。 */
  var TRACK_SYNC_MS = 10 * 60 * 1000;
  var TRACK_SYNC_QUIET_MS = 30 * 60 * 1000;
  var trackSyncAt = {};      // '<period>|<code>' -> ms（内存，不落盘：重启后先算一遍更稳）
  var trackSyncQuiet = {};   // '<period>|<code>' -> true = 上一轮无变化，退避到 30 分钟
  var trackSyncBusy = {};    // '<period>|<code>' -> true = 这一轮还没回来，防重入

  function trackSyncDue(code, rec, now) {
    if (!rec || rec.pending) return false;              // 等待卡走 checkPendingUpgrade
    var key = rec.period + '|' + code;
    if (trackSyncBusy[key]) return false;
    var at = trackSyncAt[key];
    if (!at) return true;
    return (now - at) >= (trackSyncQuiet[key] ? TRACK_SYNC_QUIET_MS : TRACK_SYNC_MS);
  }

  /** 遍历全部追踪股推进一次。force=true 跳过时间闸（测试/手动）。返回完成数。 */
  function syncTrackStates(force) {
    var codes = Object.keys(trackMap);
    if (!codes.length || !panel) return Promise.resolve(0);   // onResume 可能早于面板就绪
    var now = Date.now();
    var todo = codes.filter(function (code) {
      return force ? (trackMap[code] && !trackMap[code].pending) : trackSyncDue(code, trackMap[code], now);
    });
    if (!todo.length) return Promise.resolve(0);
    /* 每轮上限：切回 App 时可能十几只同时到期，一口气全拉会撞数据源限流 ——
       拿不到数就等于这一轮没盯（还没时间戳，下一轮又重来）。按「最久没算过的优先」
       排队，一轮最多 MAX_PER_ROUND 只，其余的下一轮自然轮到（算过的那批会被排到后面）。 */
    var MAX_PER_ROUND = 12;
    if (todo.length > MAX_PER_ROUND) {
      todo.sort(function (a, b) {
        var ra = trackMap[a], rb = trackMap[b];
        return (trackSyncAt[ra.period + '|' + a] || 0) - (trackSyncAt[rb.period + '|' + b] || 0);
      });
      todo = todo.slice(0, MAX_PER_ROUND);
    }
    var st = panel.getState();
    var prices = {}, done = 0, idx = 0, CONC = 2;   // 并发压到 2，别把数据源打爆

    function worker() {
      if (idx >= todo.length) return Promise.resolve();
      var code = todo[idx++];
      var rec = trackMap[code];
      if (!rec) return worker();
      var key = rec.period + '|' + code;
      trackSyncBusy[key] = true;
      return CLDataSource.getKlines(code, rec.period, TRACK_LIMIT, st.adjust)
        .then(function (d) {
          if (d) CLDataSource.withTimestamps(d);
          var ks = (d && d.klines) || [];
          if (!ks.length) return;
          var res = ChanEngine.analyze(ks, st.params);
          var ch = advanceTrackState({ code: code, period: rec.period, klines: ks }, res);
          trackSyncAt[key] = Date.now();
          trackSyncQuiet[key] = !ch;
          var c = ks[ks.length - 1].c;
          if (c != null) prices[code] = c;   // 顺手当现价用：不在自选里的追踪股也能判条件单
          done++;
        })
        .catch(function () { /* 取数失败：不写时间戳，下一轮重试 */ })
        .then(function () { delete trackSyncBusy[key]; return worker(); });
    }
    var all = [];
    for (var k = 0; k < CONC; k++) all.push(worker());
    return Promise.all(all).then(function () {
      if (done) {
        applyTrackToViews();                       // 正在看的图立刻反映新阈值
        renderWatchlist();
        checkTrackAlerts(null, prices);            // 条件单/时间单判定
      }
      return done;
    });
  }

  /* ------------------------------------------------- 30 分时机 + 日线反向（1.8.0→1.8.1）
   * 心法：日线定方向、30 分定时机。对每只追踪中的标的定时做两件事：
   *   ① 拉 30 分数据现算：同向信号 → 记 rec.timing 提醒「时机到」（key 去重，
   *      同一信号反复算出不重报）；时机已到后又出**反向**信号 → 时机失效
   *      （failTiming 清 timing 回「在等」，报一次，自动去重）。
   *   ② 日线反向信号：多头持仓后日线出一卖（空头出一买）→ 提醒（updateReverse，
   *      key 去重；rec.reverse 保留最近一次，不随信号消失/同向清除，防横跳）。
   * 拉数失败静默跳过（下一轮再试）。force=true 忽略间隔抑制（测试/手动刷新）。 */
  function checkTimingAll(force) {
    var st = panel.getState();
    Object.keys(trackMap).forEach(function (code) {
      var rec = trackMap[code];
      if (!force && rec.timingCheckedAt && Date.now() - rec.timingCheckedAt < TIMING_FRESH_MS) return;
      rec.timingCheckedAt = Date.now();
      /* 等待卡走自己的检查（2.1.0）：它没有条件单可盯，只等信号出现 */
      if (rec.pending) { checkPendingUpgrade(code, rec, force); return; }
      var onHit = function (r) {
        if (!r || !r.hit) return;
        CLTrack.save(trackMap);
        applyTrackToViews();   // 图上左上角的「时机」状态随手刷新
        toast((rec.name || code) + '：' + r.text);
        notifyNative((rec.name || code) + ' 追踪提醒', r.text, code);
        renderWatchlist();
      };
      /* ① 30 分时机 / 时机失效 —— 仅当追踪级别高于 30m 时才有「时机」可言；
         追踪周期本身是 30m 时方向与时机同级别（建卡的信号自己就会触发），跳过。
         1.9.12：追踪级别从恒日线放宽为可选，此处随 rec.period 判断。
         注意只能跳过 ①：② 的本级别反向对 30m 卡同样成立（卡面 trackStatusHtml
         也保留 reverse 行），原先这里直接 return 把两个一起跳了 —— 30m 卡永远
         收不到「本级别反向信号」。 */
      if (rec.period !== '30m') {
        CLDataSource.getKlines(code, TIMING_PERIOD, 200, st.adjust).then(function (d) {
          CLDataSource.withTimestamps(d);
          var ks = (d && d.klines) || [];
          if (!ks.length) return;
          var res = ChanEngine.analyze(ks, st.params);
          var sig = CLScanner.pickSignal(ks, res, { maxLag: SCAN.maxLag });
          var r = CLTrack.updateTiming(rec, sig);
          if (!r.hit) r = CLTrack.failTiming(rec, sig);
          onHit(r);
        }).catch(function () { /* 取数失败下一轮再试，时机检查不该打扰人 */ });
      }
      /* ② 本级别反向信号（走 ensureSignal：主图已加载零请求，否则现拉带缓存）。
         1.9.12：反向检查跟随记录自身级别（rec.period），不再恒为日线。 */
      ensureSignal(code, rec.period || TRACK_PERIOD).then(function (sig) {
        if (!sig || sig.failed || sig.none) return;
        onHit(CLTrack.updateReverse(rec, sig));
      }).catch(function () {});
    });
  }

  /* ------------------------------------------------- 等待卡 → 作战卡（2.1.0）
   * 频率按级别分（用户拍板）：日线只在收盘后查一次 —— 日线信号本就收盘才定，
   * 盘中拿未走完的 K 线判会闪；60m/30m 盘中每 5 分钟。
   * 实际调度：搭在行情刷新上（`refreshQuotes` 每 10 分钟一轮，仅 app 可见时），
   * `pendingDue` 的 5 分钟只是下限抑制 —— 卡片文案按**真实节奏（10 分钟）**写，
   * 不为凑文案去加定时器。
   * 一律 getKlines 现算，**不读 sigCache** —— 那里的「无信号」是永久缓存，
   * 读它就永远等不到信号。
   */
  var PEND_MS = 5 * 60 * 1000;

  function ymd(d) {
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  function pendingDue(rec, now) {
    var t = now || Date.now();
    var d = new Date(t);
    var wd = d.getDay();
    if (wd === 0 || wd === 6) return false;                  // 周末不查
    var hm = d.getHours() * 60 + d.getMinutes();
    if (rec.period === 'daily') {
      if (hm < 15 * 60 + 5) return false;                    // 收盘后才有确定的日线
      return rec.lastDailyCheck !== ymd(d);                   // 一天一次
    }
    if (hm < 9 * 60 + 25) return false;                      // 分钟级：开盘前不查
    /* 收盘后不自动查（2.4.1 回滚 2.4.0 的「补查一次」）。
       分钟级卡的口径是「盘中盯」：最后一根 15:00 定稿后不再自动拉数。
       晚上想看当天收盘后的结论，走手动刷新（force 会跳过时间门）。 */
    if (hm > 15 * 60 + 5) return false;
    return !rec.lastPendCheck || (t - rec.lastPendCheck) >= PEND_MS;
  }

  function checkPendingUpgrade(code, rec, force) {
    var now = Date.now();
    if (!force && !pendingDue(rec, now)) return;
    /* 时间戳只在**真拿到 K 线之后**才盖（2.3.2）：日线一天只有收盘后这一次机会，
       原先在发请求前就盖，取数失败/返回空会让这张卡当天再也不查 —— 第二天才发现
       昨天该出的信号。失败就留空，下一轮（行情刷新的 10 分钟）自然重试。 */
    var st = panel.getState();
    CLDataSource.getKlines(code, rec.period, TRACK_LIMIT, st.adjust).then(function (d) {
      CLDataSource.withTimestamps(d);
      var ks = (d && d.klines) || [];
      if (!ks.length) { CLTrack.save(trackMap); return; }
      var got = Date.now();
      rec.lastPendCheck = got;
      if (rec.period === 'daily') rec.lastDailyCheck = ymd(new Date(got));
      var res = ChanEngine.analyze(ks, st.params);
      var sig = CLScanner.pickSignal(ks, res, { maxLag: SCAN.maxLag });
      if (!sig) {                       // 还没有信号 → 看看是不是「回抽中」（2.2.0）
        touchCandidate(code, rec, ks, res);
        CLTrack.save(trackMap);
        return;                         // 检查时间戳要落盘，否则每轮重拉
      }
      sig.period = rec.period;
      withAtr(sig, ks);
      var plan = CLTrack.buildPlan(sig, null, rec.period,
        { fmtPrice: fmtPrice, fmtCond: fmtCond, atr20: sig.atr20 });
      if (!CLTrack.upgrade(rec, sig, plan)) return;
      delete rec.cand;                  // 信号已接管，候选态功成身退
      sig.ts = Date.now();
      sigCache[rec.period + '|' + code] = sig;        // 列表徽标/菜单文案立刻同步
      CLTrack.save(trackMap);
      applyTrackToViews();
      renderWatchlist();
      var perCN = CLTrack.PERIOD_CN[rec.period] || rec.period;
      var txt = perCN + '出现' + (sig.note || (sig.type > 0 ? '买点' : '卖点')) +
                '，已生成作战卡' +
                (plan.condStop != null ? '（条件单 ' + fmtCond(plan.condStop) + '）' : '');
      toast((rec.name || code) + '：' + txt);
      notifyNative((rec.name || code) + ' 信号出现', txt, code);
    }).catch(function () { /* 取数失败下一轮再试 */ });
  }

  /** 回抽候选（2.2.0）：等待卡在信号出现**之前**就给出作废线与两档挂单价。
   *  只对等待中的追踪股算，搭在 checkPendingUpgrade 已有的那一次 getKlines 上，
   *  **不新增任何请求**。
   *
   *  去重（实测 225 个候选片段：56% 十根内成信号、33% 破线、11% 既没成信号也没破线
   *  就消散 —— 候选本来就会闪）：
   *    key = 类别|作废线，**同一条候选只提醒一次**（出现一次 + 作废一次）。
   *    候选暂时消失（回抽笔被延长、中枢重组）只把 live 置 false，不回退记录，
   *    重新出现时静默恢复 —— 否则贴线抖动会把通知刷爆（每 10 分钟查一次，不防抖
   *    一天能推几十条）。
   *    2.3.0：去掉「按天重置」—— 回抽拖几天时每天重推一条一模一样的「回抽中」
   *    是纯噪音，卡上琥珀态一直可见；作废线变了（key 变）才按新候选再报。
   */
  function touchCandidate(code, rec, ks, res) {
    var list = CLScanner.candidates(ks, res, {});
    var cur = list.length ? list[0] : null;
    var close = ks.length ? ks[ks.length - 1].c : null;
    var nm = rec.name || code;
    var perCN = CLTrack.PERIOD_CN[rec.period] || rec.period;
    var lvCN = function (v) { return LEVEL_CN[v] || v; };
    var prev = rec.cand || null;
    var dirty = false;

    if (cur) {
      var key = cur.level + '|' + cur.invalid.toFixed(4);
      if (!prev || prev.key !== key) {
        prev = rec.cand = { key: key, level: cur.level, type: cur.type,
                            invalid: cur.invalid, invalidRule: cur.invalidRule,
                            refs: cur.refs.slice(), retr: cur.retr,
                            live: true, dead: false };
      } else {
        prev.live = true; prev.dead = false;
        prev.refs = cur.refs.slice(); prev.retr = cur.retr;
      }
      dirty = true;
      /* 提醒：同一条候选只报一次「出现」，不管中间闪了几次 */
      var seen = rec.candSeen;
      if (!seen || seen.key !== key) {
        rec.candSeen = { key: key };
        var body = perCN + '回抽中，作废线 ' + fmtPrice(cur.invalid) +
                   '（' + cur.invalidRule + '），挂单参考 ' +
                   fmtPrice(cur.refs[0]) + ' / ' + fmtPrice(cur.refs[1]) +
                   '，跌破作废线撤单';
        toast(nm + '：' + body);
        notifyNative(nm + ' 回抽中 · ' + lvCN(cur.level) +
                     (cur.type > 0 ? '买' : '卖') + '候选', body, code);
      }
      CLTrack.save(trackMap);
      applyTrackToViews(); renderWatchlist();
      return;
    }

    if (!prev) return;
    /* 候选没了：跌破作废线 → 「作废、撤单」；结构自己走没了 → 只把显示关掉，不回退记录 */
    var broke = prev.live && close != null &&
      (prev.type > 0 ? close < prev.invalid : close > prev.invalid);
    if (prev.live) { prev.live = false; dirty = true; }
    if (broke) {
      prev.dead = true;
      var dseen = rec.candDead;
      if (!dseen || dseen.key !== prev.key) {
        rec.candDead = { key: prev.key };
        var b2 = perCN + '回抽跌破 ' + fmtPrice(prev.invalid) + '（' + prev.invalidRule +
                 '），' + lvCN(prev.level) + (prev.type > 0 ? '买' : '卖') + '候选作废，撤单';
        toast(nm + '：' + b2);
        notifyNative(nm + ' 候选作废', b2, code);
      }
    }
    if (dirty) {
      CLTrack.save(trackMap);
      applyTrackToViews(); renderWatchlist();
    }
  }

  /** 系统通知（安卓壳有 CLAndroid 时）：追踪状态跃迁的第二个出口。
   *  code 用来做「点通知跳到该股」：原生塞进 Intent extra，MainActivity 收到后
   *  evaluate ChanLensApp.open(code)（1.9.13）。桌面 Chrome 插件没有原生桥，
   *  返回 false，界面 toast 即全部。 */
  function notifyNative(title, body, code) {
    try {
      if (window.CLAndroid && typeof window.CLAndroid.notify === 'function') {
        window.CLAndroid.notify(String(title || 'ChanLens'), String(body || ''),
                                String(code || ''));
        return true;
      }
    } catch (e) { /* 原生桥异常时不影响 toast 兜底 */ }
    return false;
  }

  /** 动态盯梢：现价触碰失效位/止盈位时提醒。priceOfCurrent 优先（实时 K 线收盘），
   *  priceMap 次之（2.6.0 独立推进时顺手拿到的刚取的收盘价，覆盖不在自选里的追踪股），
   *  其余追踪标的用行情快照价。hit 只报一次，标记写回记录。 */
  function checkTrackAlerts(priceOfCurrent, priceMap) {
    var changed = false;
    Object.keys(trackMap).forEach(function (code) {
      var rec = trackMap[code];
      var px = (code === current.code && priceOfCurrent != null) ? priceOfCurrent
             : (priceMap && priceMap[code] != null) ? priceMap[code]
             : (quotes[code] && quotes[code].price != null ? quotes[code].price : null);
      if (px == null) return;
      var r = CLTrack.check(rec, px);
      if (r.hit) {
        if (r.hit === 'cond') rec.alertedStop = true;
        else if (r.hit === 'timer') rec.alertedTimer = true;
        changed = true;
        toast((rec.name || code) + '：' + r.text);
        notifyNative((rec.name || code) + ' 追踪提醒', r.text, code);
      }
    });
    if (changed) { CLTrack.save(trackMap); applyTrackToViews(); }  // 盯梢命中随手刷 HUD
  }

  /** 切回 app（onResume）时只拉追踪股的行情做一次检查 —— 防误触老规矩：
   *  一次批量请求只含追踪的几只，自选列表的行情仍走 10 分钟兜底节奏。
   *  打开瞬间的跃迁（比如盘中破了失效位）直接进通知栏。
   *  2.6.0：顺手把全部追踪股推进一遍（动盈/条件单/时间单），
   *  这样「打开哪张图」不再决定谁的阈值会被更新。 */
  function refreshTracked() {
    var codes = Object.keys(trackMap);
    if (!codes.length) return Promise.resolve();
    return CLMarket.fetchQuotes(codes).then(function (m) {
      if (!m || !Object.keys(m).length) return;
      Object.keys(m).forEach(function (c) {
        if (m[c] && m[c].price != null) quotes[c] = m[c];
      });
      checkTrackAlerts();
    }).catch(function () { /* 拿不到就算了，10 分钟兜底会再查 */ })
      .then(function () { return syncTrackStates(); });
  }

  /** 取消追踪 / 取消等待 */
  function cancelTrack(code) {
    var rec = trackMap[code];
    CLTrack.del(trackMap, code);
    applyTrackToViews();
    renderWatchlist();
    setStatus(rec ? '已取消' + (CLTrack.PERIOD_CN[rec.period] || rec.period) +
                    (rec.pending ? '等待' : '追踪') : '已取消追踪');
  }

  /** 点图上左上角的追踪摘要 = 直接打开作战卡（1.8.1）。
   *  摘要只画在追踪记录所属级别（恒为日线）的那张图上，能点到就说明有计划可看；
   *  viewMode 打开的是已存计划，动态状态（条件单/时间单/反向）按当前记录实时渲染。 */
  function onNoteTap() {
    if (!current.code) return;
    openTrackCard({ code: current.code, name: current.name }, true);
  }

  /* ---- 菜单：长按/右键共用。追踪条目置顶，分类/删除沿用原有条目 ---- */
  function openItemMenu(item, x, y) {
    var ents = [];
    var rec = trackMap[item.code];
    if (rec) {
      var rcn = CLTrack.PERIOD_CN[rec.period] || rec.period;
      ents.push({ label: rec.pending ? ('等待中：' + rcn + ' 买卖点')
                                     : ('追踪中：' + (rec.dir > 0 ? '做多 ▲' : '做空 ▼') + ' ' + rcn + ' ' + rec.note),
                  disabled: true });
      ents.push({ label: rec.pending ? '取消等待' : '取消追踪', danger: true,
                  fn: function () { cancelTrack(item.code); } });
      ents.push({ sep: true });
      /* 已追踪：这个入口就是「查看/重算计划」；等待卡打开的是只读等待视图 */
      ents.push({ label: rec.pending ? '查看（等待卡）' : '查看计划（' + rcn + '）',
                  fn: function () { openTrackCard(item, false); } });
    } else {
      /* 未追踪：按「周期选择-追踪周期」判方向（1.9.12 起可选，默认日线）。
         有信号 → 标签写类别；无信号 → 标「等信号」，点进去建等待卡（2.1.0）。 */
      var sg = signalOf(item.code, TRACK_PERIOD);
      var tag = (sg && !sg.none) ? ' · ' + (LEVEL_CN[sg.level] || sg.level) + (sg.type > 0 ? '买' : '卖')
                                 : ' · 等信号';
      ents.push({ label: '追踪（' + (PERIOD_LABEL[TRACK_PERIOD] || TRACK_PERIOD) + tag + '）',
                  fn: function () { openTrackCard(item, false); } });
    }
    ents.push({ sep: true });
    ents.push({ label: '复制代码 ' + item.code,
                fn: function () { copyCodes([item.code], '已复制 ' + item.code); } });
    cats.forEach(function (t) {
      if (t.id === (item.cat || UNCAT)) return;
      ents.push({ label: '移动到「' + t.name + '」', fn: function () { moveTo(item.code, t.id); } });
    });
    ents.push({ label: '新建分类并移入…', fn: function () { newCat(function (id) { moveTo(item.code, id); }); } });
    ents.push({ sep: true });
    ents.push({ label: '从自选中删除', danger: true, fn: function () { delOne(item.code); } });
    showCtx({ clientX: x, clientY: y, preventDefault: function () {} }, ents);
  }

  /* ---- 作战卡弹层 ---- */
  var trackModalEl = document.getElementById('trackModal');
  var trackHeadEl = document.getElementById('trackHead');
  var trackBodyEl = document.getElementById('trackBody');
  var trackDirRow = document.getElementById('trackDirRow');
  var trackOkBtn = document.getElementById('trackOk');
  var trackRetrackBtn = document.getElementById('trackRetrack');   // 2.5.0：重新追踪
  var trackCtx = null;   // { item, viewMode, sig, period, plan }

  /**
   * 打开作战卡。签名兼容旧调用 openTrackCard(item, dir, viewMode)：
   * 第二个参数是布尔就是新的（只带 viewMode），数字则是旧的（方向已废弃）。
   * 1.8.0：追踪不再跟随主图级别；1.9.12：级别由「周期选择-追踪周期」决定（默认日线）。
   * 该级别算不出信号、但标的已在追踪中 → 回退展示已存计划（只读）。
   */
  function openTrackCard(item, a, b, forcePeriod) {
    var viewMode = (typeof a === 'boolean') ? a : !!b;
    var rec = trackMap[item.code];
    if (viewMode && !rec) return Promise.resolve(null);
    if (viewMode) {
      trackCtx = { item: item, viewMode: true, sig: null, period: rec.period, plan: null };
      showTrackModal();
      return Promise.resolve(rec);
    }
    /* 2.5.0：forcePeriod 由「重新追踪」传入 —— 保持原卡级别，不跟着「追踪周期」设置跳。 */
    var per = forcePeriod || TRACK_PERIOD;
    var nm = item.name || item.code;
    var perCN = PERIOD_LABEL[per] || per;
    setStatus('正在按' + perCN + '计算「' + nm + '」的追踪计划…');
    return ensureSignal(item.code, per).then(function (sig) {
      if (sig && sig.failed) {
        // 取数失败 ≠ 没信号，必须说清楚，否则用户只会觉得「点了没反应」
        var msg = sig.empty ? '没取到' + nm + '的' + (PERIOD_LABEL[per] || per) + '数据'
                            : '取数失败：' + (sig.err || '网络或数据源异常');
        setStatus(msg + '，稍后重试', true);
        toast('「' + nm + '」' + msg);
        return null;
      }
      if (!sig || sig.none) {
        var rec0 = trackMap[item.code];
        if (rec0) {
          // 已追踪但该级别现算不出信号（信号走完离开 maxLag 等）→ 展示存下来的计划
          var msgR = '「' + nm + '」' + (PERIOD_LABEL[rec0.period] || rec0.period) +
                     (rec0.pending ? '暂无买卖点，已登记等待（出现即提醒）'
                                   : '暂无买卖点，下面显示的是已存的追踪计划');
          setStatus(msgR);
          trackCtx = { item: item, viewMode: true, sig: null, period: rec0.period, plan: null };
          showTrackModal();
          return rec0;
        }
        var msg2 = '「' + nm + '」' + perCN + '暂无买卖点 → 可先登记等待，出现即提醒';
        setStatus(msg2);
        /* 2.1.0：无信号也能预设。候选池是提前选好的，等看见信号才建卡等于只能追高；
           这里开一张「等待卡」——只登记代码/级别，不编任何价格，
           该级别一出现买卖点就自动补全成作战卡（checkPendingUpgrade）。 */
        trackCtx = { item: item, viewMode: false, sig: null, period: per, plan: null, pending: true };
        showTrackModal();
        return null;
      }
      trackCtx = { item: item, viewMode: false, sig: sig, period: sig.period || per, plan: null };
      showTrackModal();
      return sig;
    });
  }

  function showTrackModal() {
    if (!trackCtx) return;
    var ctx = trackCtx;
    ctx.plan = null;
    if (trackDirRow) trackDirRow.style.display = 'none';   // 1.7.0：方向由信号决定，不再选
    trackOkBtn.style.display = ctx.viewMode ? 'none' : '';
    trackOkBtn.textContent = ctx.pending ? '开始等待' : '确认追踪';
    /* 2.5.0：只有已追踪（viewMode）才有「重新追踪」；新建/等待预览态不显示 */
    if (trackRetrackBtn) trackRetrackBtn.style.display = ctx.viewMode ? '' : 'none';
    document.getElementById('trackCancel').textContent = ctx.viewMode ? '关闭' : '取 消';
    renderTrackCard();
    trackModalEl.classList.remove('hidden');
  }

  /** 时机时间戳的短格式：MM-DD HH:mm */
  function fmtTs(ts) {
    var d = new Date(ts), p = function (n) { return n < 10 ? '0' + n : '' + n; };
    return p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  /**
   * 作战卡状态区（1.8.0）：把「建卡定死的 / 还在等的 / 跟踪中动态的」分三行写清。
   * d: { dir, period, note, entry, stop, target, trail, timing }
   * 目的：打开卡就知道现在跟踪到哪一步、还有什么没出现，不用去图上找线。
   */
  function trackStatusHtml(d) {
    if (!d) return '';
    /* 等待卡（2.1.0）：还没有结构，能说的只有「在等什么」 */
    if (d.pending)
      return '<div><b>等待中</b>：' + (CLTrack.PERIOD_CN[d.period] || d.period) +
             '级别出现买卖点后自动生成作战卡并提醒</div>';
    var long = d.dir > 0;
    var fixed = [];
    if (d.entry != null) fixed.push('参考 ' + fmtPrice(d.entry));
    if (d.stop != null) fixed.push('失效 ' + fmtPrice(d.stop));
    var h = '<div><b>已定</b>：' + (long ? '做多 ▲' : '做空 ▼') + ' · ' +
      (CLTrack.PERIOD_CN[d.period] || d.period) + ' ' + (d.note || '') +
      (fixed.length ? ' ｜ ' + fixed.join(' ｜ ') : '') + '</div>';
    /* 出场三层（2026-10-24 手册）：条件单（唯一必做）/ 时间单（盘后看）/ 卖点（可选）
       —— 不再有「目标位」这一层。 */
    var trig = d.condStop != null ? d.condStop : d.stop;
    var exit = [];
    if (trig != null)
      exit.push('条件单触发 ' + fmtCond(trig) +
        (d.atr20 != null ? '（' + (d.trail != null ? '动盈' : '失效') + ' ∓0.5×ATR20）' : ''));
    if (d.trail != null) exit.push('动盈 ' + fmtPrice(d.trail) + '（只朝有利方向移）');
    if (exit.length) h += '<div><b>出场</b>：' + exit.join(' ｜ ') + '</div>';
    if (d.timerN != null) {
      h += '<div><b>时间单</b>：' + (d.bars != null ? '已持有 ' + d.bars + ' 根，' : '') +
        '规则上限 ' + d.timerN + ' 根；' +
        (d.started ? '期间涨过 → 不减半' : '一直没涨 → 走满上限就减半') + '</div>';
    }
    /* 反向：最近一次本级别反向信号（不随消失/同向清除，是「最后一次走坏」的存档）。
       手册：笔级别卖点只提示，不清仓 —— 离场只看条件单。 */
    if (d.reverse)
      h += '<div><b>反向</b>：' + (CLTrack.PERIOD_CN[d.period] || d.period) + ' ' +
           d.reverse.note + '（' + fmtTs(d.reverse.ts) +
           '）· 仅提示，不清仓</div>';
    var waits = [];
    /* 30 分同向信号只属于「方向级别高于 30m」的追踪；30m 追踪没有这一项。
       手册：信号无预测力 → 只写「参考」，不写「可进场」。 */
    var hasTiming = d.period !== '30m';
    if (hasTiming) waits.push(d.timing
      ? '<b>30分同向信号</b>：' + d.timing.note + '（' + fmtTs(d.timing.ts) + '）· 参考'
      : '30分同向' + (long ? '买' : '卖') + '点（参考，不构成进场依据）');
    if (waits.length) h += '<div><b>参考</b>：' + waits.join('；') + '</div>';
    /* 已报：盯梢提醒是「只报一次」的，报过之后卡里得有处可查 */
    var hits = [];
    if (d.timingFail) hits.push('30分反向信号（' + d.timingFail.note + ' ' + fmtTs(d.timingFail.ts) + '）');
    if (d.alertedStop) hits.push('条件单已触发');
    if (d.alertedTimer) hits.push('时间单到期');
    if (hits.length) h += '<div><b>已报</b>：' + hits.join('；') + '（提醒过）</div>';
    return h;
  }

  /* 信号标注（2026-10-24 手册）：信号没有预测力，不再写「回测验证」；
     三买止损距离中位 5.9%（一二买 3.0%/4.2%），看着安全其实风险最大。 */
  function sigTag(level, type) {
    if (level === 3 && type > 0) return '（止损距离中位 5.9%，别加仓）';
    if (level < 3 && type > 0) return '（参考）';
    return '';
  }

  function renderTrackCard() {
    var ctx = trackCtx;
    if (!ctx) return;
    /* 等待卡（2.1.0）：只讲「等什么、什么时候查、出现后怎样」，不写价格。
       2.1.1：删掉实现细节（maxLag 窗口）与自我解释，换成按级别的检查节奏。 */
    var pendRec = ctx.viewMode ? trackMap[ctx.item.code] : null;
    if (ctx.pending || (pendRec && pendRec.pending)) {
      var pr = pendRec || ctx;
      var pcn = CLTrack.PERIOD_CN[pr.period] || pr.period;
      var chk = pr.period === 'daily'
        ? '每天收盘后查一次（app 当时开着才查得上；日线信号收盘才定，盘中判会闪）'
        : 'app 开着时每 10 分钟查一次（切后台、锁屏即停）';
      trackHeadEl.textContent = '缠论追踪 · 等待信号';
      var cnd2 = (pr.cand && pr.cand.live) ? pr.cand : null;
      var candBlock = '';
      if (cnd2) {
        var cdir = cnd2.type > 0 ? 1 : -1;
        candBlock =
          '<div class="tk-meta">' +
            '<div><b>当前</b>：' + pcn + '回抽进行中 · ' +
              (LEVEL_CN[cnd2.level] || cnd2.level) + (cnd2.type > 0 ? '买' : '卖') + '候选' +
              '（自最高点已回撤 ' + (cnd2.retr * 100).toFixed(1) + '%）</div>' +
            '<div><b>作废线</b>：' + fmtPrice(cnd2.invalid) + '（' + cnd2.invalidRule +
              (cdir > 0 ? '，跌破即候选作废' : '，升破即候选作废') + '）</div>' +
            '<div><b>挂单参考</b>：' + fmtPrice(cnd2.refs[0]) + ' ／ ' + fmtPrice(cnd2.refs[1]) +
              '（距作废线 ' + (cdir > 0 ? '+' : '-') + '2% / ' +
              (cdir > 0 ? '+' : '-') + '3%，近档便宜但更难成交）</div>' +
            '<div><b>说明</b>：回抽笔还没走完，所以这里给的是价位不是信号；' +
              '止跌成笔才会生成作战卡，破线就撤单</div>' +
          '</div>' +
          '<div class="tk-warn">跌破作废线会再推一条「候选作废」提醒</div>';
      }
      trackBodyEl.innerHTML =
        '<div class="tk-meta"><b>等待</b> · ' + (ctx.item.name || ctx.item.code) + ' ' +
          ctx.item.code + ' · ' + pcn + '级别' +
          (pendRec ? ' · 登记于 ' + fmtTs(pendRec.createdAt) : '') + '</div>' +
        (candBlock ||
          ('<div class="tk-meta">' +
            '<div><b>在等</b>：' + pcn + '出现买点或卖点</div>' +
            '<div><b>方向</b>：买点做多、卖点做空（由信号决定，现在不预设）</div>' +
            '<div><b>检查</b>：' + chk + '</div>' +
            '<div><b>出现后</b>：自动算出失效位 / 条件单 / 时间单，并推送通知（点通知直接看卡）</div>' +
          '</div>' +
          '<div class="tk-warn">取消：长按列表项 → 取消等待</div>'));
      return;
    }
    var meta, status = '', items, warn = '';
    if (ctx.viewMode) {
      var rec = trackMap[ctx.item.code];
      trackHeadEl.textContent = '缠论追踪 · 计划';
      meta = '<b class="' + (rec.dir > 0 ? 'up' : 'dn') + '">' + (rec.dir > 0 ? '做多 ▲' : '做空 ▼') + '</b> · ' +
        (CLTrack.PERIOD_CN[rec.period] || rec.period) + ' ' + rec.note +
        sigTag(rec.level, rec.type) +
        ' · ' + new Date(rec.createdAt).toLocaleDateString() +
        (rec.confirmed ? '' : ' · <b>未定型</b>');
      status = trackStatusHtml(rec);
      /* 第 4 句的触发价是建卡快照，而 condStop 会随动盈上移（每轮推进重算）。
         不重画就出现「文字写 9.60、状态区和图上都是 10.25」两个价并存。 */
      items = (rec.lines || []).map(function (s, i) {
        if (i === 3 && !rec.pending) {
          s = CLTrack.hangLine(rec.dir, rec.condStop, fmtCond, rec.trail != null);
        }
        return '<li>' + s + '</li>';
      }).join('');
    } else {
      var sig = ctx.sig;
      ctx.period = sig.period || ctx.period;
      ctx.plan = CLTrack.buildPlan(sig, null, ctx.period,
        { fmtPrice: fmtPrice, fmtCond: fmtCond, atr20: sig.atr20 });
      ctx.dir = ctx.plan.dir;
      trackHeadEl.textContent = '缠论追踪 · 作战卡';
      meta = '<b class="' + (ctx.plan.dir > 0 ? 'up' : 'dn') + '">' +
        (ctx.plan.dir > 0 ? '做多 ▲' : '做空 ▼') + '</b>（方向由' +
        (sig.type > 0 ? '买点' : '卖点') + '决定） · ' +
        (ctx.item.name || ctx.item.code) + ' ' + ctx.item.code + ' · ' +
        (PERIOD_LABEL[ctx.period] || ctx.period || '') + ' ' + sig.note +
        sigTag(sig.level, sig.type) +
        '<br>参考入场（现价口径）：<b>' + fmtPrice(ctx.plan.entry) + '</b>' +
        (sig.ratio != null ? ' · 背驰力度比 ' + sig.ratio.toFixed(2) : '');
      status = trackStatusHtml({ dir: ctx.plan.dir, period: ctx.period, note: sig.note,
        entry: ctx.plan.entry, stop: ctx.plan.stop, condStop: ctx.plan.condStop,
        atr20: ctx.plan.atr20, trail: ctx.plan.trail, timing: null });
      items = ctx.plan.lines.map(function (s) { return '<li>' + s + '</li>'; }).join('');
      if (!sig.confirmed)
        warn = '<div class="tk-warn">⚠ 信号未定型：分型右侧可能修订，确认前等 readyK+1 根走完。</div>';
    }
    trackBodyEl.innerHTML = '<div class="tk-meta">' + meta + '</div>' +
      (status ? '<div class="tk-meta">' + status + '</div>' : '') +
      '<ol>' + items + '</ol>' + warn;
  }

  trackOkBtn.addEventListener('click', function () {
    var ctx = trackCtx;
    if (!ctx || ctx.viewMode) return;
    /* 等待卡：只登记代码 + 级别，不写任何价格（信号出现后由 checkPendingUpgrade 补全） */
    if (ctx.pending) {
      var p = CLTrack.makePending(ctx.item.code, ctx.item.name, ctx.period);
      CLTrack.set(trackMap, ctx.item.code, p);
      applyTrackToViews();
      renderWatchlist();
      trackModalEl.classList.add('hidden');
      toast('已开始等待：' + (p.name || p.code) + ' ' +
            (CLTrack.PERIOD_CN[p.period] || p.period) + ' 买卖点，出现即提醒');
      return;
    }
    if (!ctx.plan) return;
    var sig = ctx.sig, plan = ctx.plan;
    var rec = {
      code: ctx.item.code, name: ctx.item.name || ctx.item.code,
      dir: plan.dir, period: ctx.period,
      level: sig.level, type: sig.type, note: sig.note, confirmed: !!sig.confirmed,
      markK: sig.markK,       // 信号标记位：动盈只认这之后的回调笔（推进时要用）
      startK: sig.markK,      // 时间单从信号那根开始数「几根未启动」
      markT: sig.t || null,   // 2.6.0：信号那根的时间戳 —— 窗口滑动后靠它重新定位下标
      entry: plan.entry, stop: plan.stop, stopRule: plan.stopRule,
      condStop: plan.condStop, atr20: plan.atr20,
      trail: plan.trail,
      lines: plan.lines, createdAt: Date.now(),
      /* 建卡时价格已在条件单触发价另一侧 → 立刻提醒没有意义，直接标记已报 */
      alertedStop: plan.condStop != null && plan.entry != null &&
        (plan.dir > 0 ? plan.entry <= plan.condStop : plan.entry >= plan.condStop),
      alertedTimer: false, started: false, bars: 0
    };
    CLTrack.set(trackMap, ctx.item.code, rec);
    applyTrackToViews();
    renderWatchlist();
    trackModalEl.classList.add('hidden');
    toast('已进入追踪：' + rec.name + ' ' + (rec.dir > 0 ? '做多 ▲（' : '做空 ▼（') +
          (CLTrack.PERIOD_CN[rec.period] || rec.period) + '）');
  });
  /* 2.5.0：重新追踪 —— 结果等价于「取消追踪 → 再追踪」，但**不先删记录**：
     预览被取消时旧卡还在（删早了等于白丢一张卡）。点「确认追踪」后 CLTrack.set
     整条覆盖，动盈/时间单计数/已报标记全部从零开始，与手动重来完全一致。 */
  if (trackRetrackBtn) trackRetrackBtn.addEventListener('click', function () {
    var ctx = trackCtx;
    if (!ctx || !ctx.viewMode) return;
    var item = ctx.item, per = ctx.period;
    /* 清该股该周期的信号缓存，逼 ensureSignal 重新取数现算 —— 不清会拿旧信号算出同一张卡 */
    delete sigCache[per + '|' + item.code];
    trackModalEl.classList.add('hidden');
    setStatus('正在按当前结构重算「' + (item.name || item.code) + '」的追踪计划…');
    openTrackCard(item, false, undefined, per).catch(function (e) {
      toast('重新追踪失败：' + ((e && e.message) || String(e)));
    });
  });
  document.getElementById('trackCancel').addEventListener('click', function () {
    trackModalEl.classList.add('hidden');
  });
  /* 1.7.0：方向 pill 已移除（方向由信号类型决定），这行只保留一个显式说明：
     万一还有旧页面/旧测试点进来，不做事也不报错。 */
  if (trackDirRow) trackDirRow.style.display = 'none';

  /**
   * 多图联动：同步「缩放倍数」而不是绝对时间窗口。
   * 各周期数据跨度相差极大（日线数年 vs 5 分钟数天），广播绝对窗口会被
   * 各图 clamp 成完全不同的跨度，再缩放时就会出现跳变。改为各图按自身
   * 当前跨度同比缩放，锚点用相对位置，视觉上两图始终同步。
   */
  function eachView(fn) {
    if (syncing) return;
    syncing = true;
    views.forEach(function (v) { fn(v); v.draw(); });
    syncing = false;
  }

  function onZoom(g) {
    if (g && g.reset) { eachView(function (v) { v.zoomReset(g.reset); }); return; }
    eachView(function (v) { v.zoomBy(g.factor, g.pxRatio); });
  }

  function onPan(g) { eachView(function (v) { v.panBy(g.dFrac); }); }

  function zoomFull() {
    eachView(function (v) { v.zoomFull(); });
    panel.setStatus('已全览：两图均显示完整数据区间');
  }

  /** 「重算」= 强制作废全部缓存再重建（强制路径：长按/Shift+点）：
   *  ① datasets（分析结果多槽缓存） ② sigCache（追踪现算）
   *  ③ CLDataSource.clearCache()（content 请求缓存 + 末端兜底抑制表
   *     + background 请求缓存 —— 后两层在非交易时段 TTL 拉长到开盘，
   *     不显式清的话「重算」就名不副实了）。
   *  清完先念一句，rebuild 完成后在统计行尾部带上「已清缓存重拉」结论。 */
  function forceRecalc() {
    datasets = {};
    sigCache = {};
    try { CLDataSource.clearCache(); } catch (e) { /* 预览环境没有该模块 */ }
    panel.setStatus('已清除全部缓存（K线 / 信号 / 请求缓存），正在重新拉取行情…');
    return rebuild({ note: '「重算」已清除全部缓存并重新拉取' });
  }

  /** 「重算」短按 = 防误触的普通重算：只清内存（datasets/sigCache）重建，
   *  请求缓存不动 —— 1 分钟内连点是命中缓存的秒开，不会重复打行情接口。
   *  强制清全部走 forceRecalc()（手机长按 / 桌面 Shift+点），两者各司其职。 */
  function lightRecalc() {
    datasets = {};
    sigCache = {};
    return rebuild({ note: '已重算（请求缓存未清；长按/Shift+点「重算」= 强制清全部）' });
  }

  /* -------------------------------------------------------------------- 动作总入口
   * 自选区（WATCH_ACTIONS）、顶栏右侧/图表右上角（CHART_ACTIONS）、参数面板
   * 「操作」区、顶栏「全览」全部走这里。新增动作 = 对应那张表加一行 +
   * 这里加一个分支，三个入口同时生效。
   * ev 可选，用于 Shift+点（强制重扫）这类修饰判断。 */
  function runAction(act, ev) {
    if (act === 'full') { zoomFull(); return; }
    if (act === 'recalc') { (ev && ev.shiftKey) ? forceRecalc() : lightRecalc(); }
    else if (act === 'export') exportJSON();
    else if (act === 'shot') saveShot();
    else if (act === 'extra') {
      extraOn = !extraOn;
      var o = {}; o[EXTRA_KEY] = extraOn;
      chrome.storage.local.set(o);
      applyTrackToViews();
      setStatus('额外（追踪价位线 / 图上短文案）已' + (extraOn ? '显示' : '隐藏'));
    }
    else if (act === 'kline') toggleKlineMode();
    else if (act === 'add') {
      if (!current.code) return;
      if (inWatchlist(current.code)) delOne(current.code);
      else {
        addToWatchlist(current.code, current.name);
        setStatus('已加入自选「' + catName(activeCat) + '」：' + (current.name || current.code));
      }
    }
    else if (act === 'import') openImport();
    else if (act === 'scan') runScan(ev && ev.shiftKey);   // Shift+点击 = 忽略缓存强制重扫
    else if (act === 'cat') {
      newCat(function (id) {
        activeCat = id;
        renderWatchlist();
        setStatus('已新建分类「' + catName(id) + '」，新加入的自选会默认放这里');
      });
    }
    else if (act === 'del') openDel();
    else if (act === 'reset') {
      panel.resetState();
      // 重置会把参数写回默认值，这里必须像 onParamChange 那样重新应用一遍：
      // 否则「数据源/扫描周期」这类不在引擎里的开关还停在被重置前的状态
      var rstParams = (panel.getState() || {}).params;
      syncScanPeriod(rstParams);
      syncTrackPeriod(rstParams);
      syncDataSource(rstParams);
      datasets = {};
      rebuild();
    }
  }

  /* -------------------------------------------------------------------- 导出 */
  function exportJSON() {
    var st = panel.getState();
    var payload = { code: current.code, name: current.name, exportedAt: new Date().toISOString(),
                    params: st.params, levels: {} };
    Object.keys(datasets).forEach(function (p) {
      var d = datasets[p];
      if (!d || d.code !== current.code) return;
      var res = ChanEngine.analyze(d.klines, st.params);
      payload.levels[p] = {
        period: p,
        source: d.source,
        klines: d.klines,
        stats: res.stats,
        zhongshus: res.zhongshus,
        divergences: res.divergences,
        points: res.points,
        bis: res.bis.map(function (b) {
          return { dir: b.dir, startK: b.startK, endK: b.endK, startPrice: b.startPrice, endPrice: b.endPrice, confirmed: b.confirmed };
        }),
        segs: res.segs.map(function (s) {
          return { dir: s.dir, startK: s.startK, endK: s.endK, pens: s.penCount, confirmed: s.confirmed };
        })
      };
    });
    /* 文件名不带时间戳：同标的重复导出就是同一个文件，手机上好找 */
    CLDataSource.downloadJSON('chanlens_' + current.code + '.json', payload);
    panel.setStatus('已导出 chanlens_' + current.code + '.json → 系统「下载」目录，' +
                    '可直接喂给 D:\\Trading 里的 Python 做回测');
  }

  function saveShot() {
    if (!views.length) return;
    var a = document.createElement('a');
    a.href = views[0].canvas.toDataURL('image/png');
    a.download = 'chanlens_' + current.code + '.png';
    document.body.appendChild(a); a.click(); a.remove();
    panel.setStatus('已保存主图截图');
  }

  /* -------------------------------------------------------------------- 搜索 */
  var searchTimer = null;
  searchInput.addEventListener('input', function () {
    clearTimeout(searchTimer);
    var text = searchInput.value.trim();
    if (!text) { hideSuggest(); return; }
    searchTimer = setTimeout(function () { runSearch(text); }, 220);
  });

  searchInput.addEventListener('keydown', function (e) {
    if (suggestBox.classList.contains('hidden')) {
      if (e.key === 'Enter') {
        var raw = searchInput.value.trim();
        var m = raw.match(/(\d{6})/);
        if (m) pick({ code: m[1], name: '' });
      }
      return;
    }
    if (e.key === 'ArrowDown') { activeSuggest = Math.min(activeSuggest + 1, suggestItems.length - 1); paintSuggest(); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { activeSuggest = Math.max(activeSuggest - 1, 0); paintSuggest(); e.preventDefault(); }
    else if (e.key === 'Enter') {
      var item = suggestItems[activeSuggest >= 0 ? activeSuggest : 0];
      if (item) pick(item);
      e.preventDefault();
    } else if (e.key === 'Escape') { hideSuggest(); }
  });

  function runSearch(text) {
    searchSuggest(text)
      .then(function (list) { suggestItems = (list || []).slice(0, 10); activeSuggest = 0; paintSuggest(); })
      .catch(function () { suggestItems = []; paintSuggest(); });
  }

  function paintSuggest() {
    suggestBox.innerHTML = '';
    suggestBox.classList.remove('hidden');
    if (!suggestItems.length) {
      var empty = document.createElement('div');
      empty.className = 'app-suggest-empty';
      empty.textContent = '没有匹配结果';
      suggestBox.appendChild(empty);
      return;
    }
    suggestItems.forEach(function (item, idx) {
      if (!/^\d{6}$/.test(String(item.code))) return;
      var row = document.createElement('div');
      row.className = 'app-suggest-item' + (idx === activeSuggest ? ' active' : '');
      var nm = document.createElement('span');
      nm.textContent = item.name || item.code;
      var cd = document.createElement('span');
      cd.className = 'code';
      cd.textContent = item.code;
      row.appendChild(nm); row.appendChild(cd);
      row.addEventListener('mousedown', function (e) { e.preventDefault(); pick(item); });
      suggestBox.appendChild(row);
    });
  }

  function hideSuggest() { suggestBox.classList.add('hidden'); suggestItems = []; }

  function pick(item) {
    hideSuggest();
    searchInput.value = '';
    if (!item) return;
    addToWatchlist(String(item.code), item.name || '');
    setCurrent(item.code, item.name || '');
  }

  document.addEventListener('click', function (e) {
    if (!suggestBox.contains(e.target) && e.target !== searchInput) hideSuggest();
  });

  /* ------------------------------------------------------------------ 导入弹层 */
  var modal = document.getElementById('importModal');
  var importText = document.getElementById('importText');
  var importPreview = document.getElementById('importPreview');
  var importStat = document.getElementById('importStat');
  var importCatEl = document.getElementById('importCat');

  /** 把分类列表灌进 <select>，selId 为默认选中项 */
  function fillCatSelect(sel, selId) {
    if (!sel) return;
    sel.innerHTML = '';
    cats.forEach(function (c) {
      var op = document.createElement('option');
      op.value = c.id;
      op.textContent = c.name + '（' + itemsOf(c.id).length + '）';
      sel.appendChild(op);
    });
    sel.value = (selId === undefined || selId === null) ? UNCAT : selId;
    if (sel.value !== String((selId === undefined || selId === null) ? UNCAT : selId)) sel.value = UNCAT;
  }

  function openImport() {
    modal.classList.remove('hidden');
    importText.value = '';
    importPreview.innerHTML = '';
    importStat.textContent = '';
    fillCatSelect(importCatEl, activeCat);
    importText.focus();
  }
  function closeImport() { modal.classList.add('hidden'); }

  function paintImportPreview() {
    var res = parseCodes(importText.value);
    importPreview.innerHTML = '';
    res.items.forEach(function (it) {
      var tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = it.name ? it.code + ' ' + it.name : it.code;
      importPreview.appendChild(tag);
    });
    res.bad.forEach(function (b) {
      var tag = document.createElement('span');
      tag.className = 'tag bad';
      tag.textContent = '跳过：' + (b.length > 10 ? b.slice(0, 10) + '…' : b);
      importPreview.appendChild(tag);
    });
    importStat.textContent = res.items.length
      ? '识别到 ' + res.items.length + ' 只' + (res.bad.length ? '，' + res.bad.length + ' 段无代码' : '')
      : (res.bad.length ? '没找到任何 6 位代码' : '');
    return res;
  }

  function doImport() {
    var res = parseCodes(importText.value);
    if (!res.items.length) { importStat.textContent = '没有可导入的代码'; return; }
    var to = importCatEl ? importCatEl.value : activeCat;
    var stat = importBulk(res.items, to);
    closeImport();
    setStatus('批量导入完成：新增 ' + stat.added + ' 只，补全名称 ' + stat.updated +
                    ' 只，归入「' + catName(to) + '」（缺失名称正在后台自动补全）');
    if (stat.added && !current.code) {
      var first = orderedItems()[orderedItems().length - 1];
      if (first) setCurrent(first.code, first.name);
    }
  }

  /* K 线形态切换（缠论K ↔ 普通K）：纯本地重算——datasets 缓存命中，不重新拉数据。
     入口：参数面板「操作」区（右上角那一组）+ 快捷区「切换」，都走 runAction('kline')。 */
  async function toggleKlineMode() {
    var st = panel.getState();
    var next = st.params.klineMode === 'merged' ? 'raw' : 'merged';
    /* 保住当前看到的那段（1.9.7）：以前 rebuild 会重建视图对象，新视图 window
       为空 -> 回默认「末尾 160 根」，正在看的那段被拉走。这里先按图记下时间窗，
       重建后还回去。两种模式的 K 线根数不同，所以记时间窗而不是第几根。 */
    var keep = views.map(function (v) {
      return v && v.window ? { t0: v.window.t0, t1: v.window.t1 } : null;
    });
    panel.setParam('klineMode', next);      // 落盘 + 同步参数面板下拉框
    await rebuild({ keepWindow: keep });    // 数据走缓存，只重算画图
    setStatus('K 线形态：' + (next === 'merged' ? '缠论 K 线（含包处理后）' : '普通 K 线（原始）'));
  }
  document.getElementById('importCancel').addEventListener('click', closeImport);
  document.getElementById('importOk').addEventListener('click', doImport);
  importText.addEventListener('input', paintImportPreview);
  importText.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeImport();
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doImport(); }
  });
  modal.addEventListener('click', function (e) { if (e.target === modal) closeImport(); });

  /* ------------------------------------------------------------------ 心法弹层（点左上角「缠」） */
  var mantraModal = document.getElementById('mantraModal');
  var logoBtn = document.getElementById('logoBtn');
  if (mantraModal && logoBtn) {
    var openMantra = function () { mantraModal.classList.remove('hidden'); };
    var closeMantra = function () { mantraModal.classList.add('hidden'); };
    logoBtn.addEventListener('click', openMantra);
    document.getElementById('mantraClose').addEventListener('click', closeMantra);
    mantraModal.addEventListener('click', function (e) { if (e.target === mantraModal) closeMantra(); });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !mantraModal.classList.contains('hidden')) closeMantra();
    });
  }

  /* 搜索框里粘贴一大段多写代码时，直接转成批量导入 */
  searchInput.addEventListener('paste', function (e) {
    var text = (e.clipboardData && e.clipboardData.getData('text')) || '';
    var found = text.match(/\d{6}/g) || [];
    if (found.length > 1) {
      e.preventDefault();
      openImport();
      importText.value = text;
      paintImportPreview();
    }
  });

  /* +自选 / −自选 切换：当前标的已在自选 → 点击移出；不在 → 加入当前高亮分类。
     按钮状态由 renderWatchlist 统一刷新（加入/删除/切换标的都会走它），
     放在函数声明区靠文件头 hoist，renderWatchlist 首行就能调用。 */
  function inWatchlist(code) {
    for (var i = 0; i < watchlist.length; i++) if (watchlist[i].code === code) return true;
    return false;
  }
  function updateAddBtn() {
    var on = !!current.code && inWatchlist(current.code);
    addBtn.textContent = on ? '− 自选' : '+ 自选';
    addBtn.classList.toggle('on', on);
  }
  /* addBtn / catBtn 的点击都走 runAction（'add' / 'cat'）：按钮由 WATCH_ACTIONS 渲染，
     行为集中在 runAction，不再分散绑定 —— 少一个「加了入口忘了行为」的坑。 */

  /* Alt + ↑/↓ 在自选股之间快速切换（按分组顺序） */
  document.addEventListener('keydown', function (e) {
    if (!e.altKey || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || !watchlist.length) return;
    e.preventDefault();
    var seq = orderedItems(), idx = -1;
    for (var i = 0; i < seq.length; i++) if (seq[i].code === current.code) idx = i;
    idx = e.key === 'ArrowDown' ? (idx + 1) % seq.length
                                : (idx - 1 + seq.length) % seq.length;
    setCurrent(seq[idx].code, seq[idx].name);
  });

  /* 窗口变化时重排图表高度 */
  var resizeTimer = null;
  window.addEventListener('resize', function () {
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(function () {
      var hs = chartHeights();
      views.forEach(function (v, i) {
        if (v && v.canvas && hs[i] != null) { v.canvas.style.height = hs[i] + 'px'; v.draw(); }
      });
    }, 160);
  });

  /* -------------------------------------------------------------------- 启动 */
  panel = CLPanel.create({
    container: stage,
    chartCount: CHART_COUNT,
    chartHeights: chartHeights(),
    onReady: function (state) {
      state.levels[0] = state.period;
      syncDataSource(state && state.params);   // 必须在首次取数之前生效
      loadAll(function () {
        syncScanPeriod(state && state.params);   // 恢复设置的扫描周期（纯读缓存）
        syncTrackPeriod(state && state.params);  // 恢复设置的追踪周期
        renderWatchlist();
        resolveMissingNames(40);   // 兼容旧数据：启动时自动补全缺失/退化为代码的名称
        refreshQuotes();           // 自选列表右侧涨跌幅
        loadScanCache();           // 上次扫描结果（纯本地，不联网）
        CLTrack.load().then(function (m) {   // 追踪记录（纯本地）
          trackMap = m || {};
          renderWatchlist();
          applyTrackToViews();
        });
        chrome.storage.local.get(EXTRA_KEY, function (o) {   // 额外显隐记忆
          if (o && o[EXTRA_KEY] === false) { extraOn = false; applyTrackToViews(); }
        });
        quoteTimer = setInterval(function () {
          if (document.visibilityState !== 'visible') return;   // 后台页不刷，省流量
          refreshQuotes();     // 自选列表右侧涨跌幅
          syncTrackStates();   // 2.6.0：追踪股的动盈/条件单/时间单独立推进（不等打开图）
        }, 600000);   // 10 分钟兜底刷新，日常看图直接刷新页面即可
        var fromUrl = new URLSearchParams(location.search).get('code');
        var initial = (fromUrl && /^\d{6}$/.test(fromUrl)) ? fromUrl : (watchlist[0] && watchlist[0].code);
        if (initial) {
          var known = null;
          for (var i = 0; i < watchlist.length; i++) if (watchlist[i].code === initial) known = watchlist[i].name;
          setCurrent(initial, known || '');
        } else {
          setStatus('顶栏输入代码或从自选股里挑一只开始，例如 600519');
        }
      });
    },
    onPeriodChange: function () { rebuild(); },   // 周期键互不冲突，不必清（1.9.9 多槽）
    onAdjustChange: function () { datasets = {}; rebuild(); },
    onParamChange: function (params) {
      syncScanPeriod(params);
      syncTrackPeriod(params);
      if (syncDataSource(params)) datasets = {};   // 换源 → 旧缓存作废，必须重取
      rebuild();
    },
    onLayerChange: function (layers) { views.forEach(function (v) { v.setLayers(layers); v.draw(); }); },
    onLevelsChange: function () { rebuild(); },
    onAction: runAction,  // 自选区 / 右上角 / 参数面板「操作」区共用同一个执行入口
    onTestNotify: function () {           // 参数「测试-通知」：走真实通知链路
      var ok = notifyNative('ChanLens 通知测试',
        '链路正常（' + new Date().toLocaleTimeString() + '）：权限与渠道都通了');
      setStatus(ok ? '已发系统通知，请看通知栏'
                   : '当前环境没有原生通知（桌面插件只有 toast），请在手机上测');
    }
  });

  window.ChanLensApp = {
    open: setCurrent,
    watchlist: function () { return watchlist.slice(); },
    ordered: function () { return orderedItems(); },
    categories: function () { return cats.map(function (c) { return { id: c.id, name: c.name, count: itemsOf(c.id).length }; }); },
    moveTo: moveTo,
    newCat: newCat,
    refreshQuotes: refreshQuotes,
    setScanPeriod: function (p) { syncScanPeriod({ scanPeriod: p }); },   // 与设置面板同步用
    setTrackPeriod: function (p) { syncTrackPeriod({ trackPeriod: p }); },   // 测试/调试：切追踪周期
    reloadScanCache: loadScanCache,   // 测试/调试：注入扫描缓存后手动重载
    quotes: function () { return JSON.parse(JSON.stringify(quotes)); },
    /* 测试/调试：当前**生效**的引擎参数（草稿不算）。2.4.1 加 —— 参数改动先存草稿，
       必须能验证「不点保存就真的没生效」，只测按钮禁用状态是不够的。 */
    params: function () { return JSON.parse(JSON.stringify(panel.getState().params)); },
    runScan: runScan,
    signals: function () { return JSON.parse(JSON.stringify(signals)); },
    /* 追踪模式（1.6.0）：供测试与调试 */
    track: function () { return JSON.parse(JSON.stringify(trackMap)); },
    cancelTrack: cancelTrack,
    openTrackCard: openTrackCard,
    openItemMenu: openItemMenu,
    setExtra: function (on) { extraOn = !!on; applyTrackToViews(); },
    curPeriod: function () {                       // 兼容旧调用：追踪已固定日线
      var st = panel && panel.getState ? panel.getState() : null;
      var p = st && st.levels && st.levels[0];
      return p || (st && st.period) || TRACK_PERIOD;
    },
    signalOf: signalOf,
    clearSigCache: function () { sigCache = {}; },   // 测试/调试：追踪现算缓存
    dsKeys: function () { return Object.keys(datasets); },   // 测试/调试：多槽缓存现状（只读）
    dsClear: function () { datasets = {}; },         // 测试/调试：只清多槽不重建（动态模拟 setup 用）
    reloadData: function () { datasets = {}; return rebuild(); },   // 测试/调试：强制重拉行情（动态模拟切换切片用）
    refreshTracked: refreshTracked,                  // onResume 链路；冒烟直接调它测「跃迁→通知」
    /* 2.6.0：独立推进。force=true 跳过时间闸（冒烟/调试用），返回本轮推进完成的只数 */
    syncTrackStates: function (force) { return syncTrackStates(force); },
    trackSyncClear: function () { trackSyncAt = {}; trackSyncQuiet = {}; trackSyncBusy = {}; },
    trackSet: function (code, rec) {                 // 测试/调试：注入/移除一条追踪记录（通知冒烟用）
      if (rec) trackMap[code] = rec; else delete trackMap[code];
      CLTrack.save(trackMap);
    },
    applyTrackToViews: applyTrackToViews,
    checkTrackAlerts: checkTrackAlerts,
    checkTiming: checkTimingAll,   // 测试/调试：force=true 忽略间隔抑制
    /* 测试/调试：只跑等待卡检查，force 跳过时间门（周末/盘中限制） */
    checkPending: function (force) {
      Object.keys(trackMap).forEach(function (c) {
        var r = trackMap[c];
        if (r && r.pending) checkPendingUpgrade(c, r, force !== false);
      });
    },
    pendingDue: pendingDue,
    /* 测试/调试：给某只等待卡跑一次回抽候选判定（ks/res 由测试注入，不发请求） */
    candCheck: function (code, ks, res) {
      var r = trackMap[code];
      if (!r) return null;
      touchCandidate(code, r, ks, res);
      return r.cand || null;
    },
    /* 动作入口对外暴露（1.9.6）：手机端 FAB / 顶栏「全览」这类不在面板里的按钮，
       以前是「按文案在参数面板里找到同名按钮再 click」——面板没渲染、按钮被隐藏、
       或动作名没写进那张手抄的映射表（1.9.5 的「切换」就是这么坏的，点了没反应）
       都会静默失效。现在直接调这个入口，不再经过 DOM。 */
    runAction: runAction
  };
})();
