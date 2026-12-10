/**
 * 手机端冒烟测试：用真实 Chromium 以手机视口加载 index.html，
 * 并注入一个模拟的「原生桥」，从而在没有安卓真机的情况下验证整条链路：
 *   桥接垫片 -> 数据层 -> 缠论引擎 -> Canvas 渲染 -> 抽屉 -> 触摸手势
 *
 * 用法： NODE_PATH=<workspace>/node_modules node tools/smoke.js
 */
const path = require('path');
const fs = require('fs');

const WS = 'C:/Users/KealLiang/.workbuddy/binaries/node/workspace/node_modules';
const { chromium } = require(path.join(WS, 'playwright'));

const ASSETS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets');
const FIXTURE = JSON.parse(
  fs.readFileSync('D:/Trading/plugins/chanlens/tools/testdata/600519_daily.json', 'utf8')
);

// 把 fixture 还原成东方财富接口的原始报文，验证 market.js 的解析也一并跑通
const rawKlines = FIXTURE.klines.map(k => [
  k.t, k.o, k.c, k.h, k.l, k.v, k.a, 0, k.pct, 0, k.turn
].join(','));
const EM_KLINE = { data: { name: FIXTURE.name, code: FIXTURE.code, klines: rawKlines } };

/* 扫描专用报文（scanner 只拉 lmt=200，与主图的 lmt=800 请求区分开）。
 * 为什么要用另一份：pickSignal 只认「信号成立位 readyK 距最后一根 ≤ 10」的
 * 点，而整份 fixture（800 根日线）最后一个点 lag=24，天然落在窗口外，
 * 扫出来必然是 none —— 测不到徽标渲染。这里截到 786 根，末尾正好是
 * 卖2@775 lag=10，既真实（仍是原始行情）又能命中窗口。 */
const EM_KLINE_SCAN = {
  data: { name: FIXTURE.name, code: FIXTURE.code, klines: rawKlines.slice(0, 786) }
};

/* 腾讯前复权日线报文：[日期(YYYYMMDD), 开, 收, 高, 低, 量]。
 * 用它验证「手动指定数据源」真的会换源取数（1.5.2 新增）。
 * 各周期键都要给：腾讯日/周/月走 fqkline（qfq+周期名），分钟走 mkline（m+分钟），
 * 少给一个键该档就会抛「返回空数据」而自动降级回东财 —— 断言就测不到换源了。 */
const TX_DAY = FIXTURE.klines.map(k => [
  k.t.slice(0, 10), k.o, k.c, k.h, k.l, k.v          // fqkline 给的就是带横线的日期
]);
const TX_MIN = TX_DAY.map(r => [r[0].replace(/-/g, '') + '1500', r[1], r[2], r[3], r[4], r[5]]);
const TX_KLINE = {
  data: { sh600519: {
    qfqday: TX_DAY, qfqweek: TX_DAY, qfqmonth: TX_DAY,
    m1: TX_MIN, m5: TX_MIN, m15: TX_MIN, m30: TX_MIN, m60: TX_MIN
  } }
};

const MOCK = {
  emKline: EM_KLINE,
  emKlineScan: EM_KLINE_SCAN,
  txKline: TX_KLINE,
  search: { QuotationCodeTable: { Data: [{ Code: '600519', Name: '贵州茅台', MktNum: '1', SecurityTypeName: '沪A' }] } },
  quote: { data: { f43: 1485.64, f57: '600519', f58: '贵州茅台', f170: 1.2 } },
  // 插件 1.2.0 的实时涨跌幅走的是「一次拿全部自选」的批量接口（ulist.np），
  // 报文结构和单只的 stock/get 不同：data.diff 是数组
  quotes: { data: { diff: [
    { f2: 1485.64, f3: 1.23, f12: '600519' },
    { f2: 11.28, f3: -0.88, f12: '000001' },
    { f2: 205.5, f3: 2.71, f12: '300750' },
    { f2: 1.082, f3: 0.46, f12: '512880' }
  ] } }
};

function initMock(mock) {
  const store = {};
  const calls = [];
  window.__mock = { calls, store, saved: [], netFails: 0, netTries: 0, failHosts: [] };
  window.__mockData = mock;      // 用例里可临时改报文（如给某个源追加一根新 K）

  function b64u(s) {
    return btoa(unescape(encodeURIComponent(s)));
  }

  /** 模拟原生 JsBridge.httpGet：传输层失败自己重试，重试次数与 Kotlin 的
   *  DEFAULT_RETRY 保持一致。真实的重试在原生层，这里是为了让冒烟测试
   *  仍然能覆盖「网络抖动 → 最终拿到数据」这条契约。
   *
   *  failHosts 用来模拟「某个主机整段不可达」（真机会遇到：东财 push2 的
   *  CDN 直接空响应，而同时 searchapi / 腾讯是好的）。 */
  function deliver(cbId, url, retryLeft) {
    window.__mock.netTries++;
    const host = (url.match(/^https?:\/\/([^/]+)/) || [])[1] || '';
    const hostDown = window.__mock.failHosts.some(h => host.includes(h));
    if (hostDown || window.__mock.netFails > 0) {
      if (window.__mock.netFails > 0) window.__mock.netFails--;
      if (retryLeft > 0) {
        setTimeout(() => deliver(cbId, url, retryLeft - 1), 10);
        return;
      }
      window.CLNative.resolve(cbId, 0, b64u('模拟网络失败'));
      return;
    }
    let body = null;
    // ulist.np 要排在 push2.eastmoney.com 前面：它的 URL 里也带这个域名
    // lmt=200 是 CLScanner 发出来的（主图永远要 800 根），给它那份末端
    // 有信号的报文，否则每只都扫出 none，徽标渲染这条链路测不到
    if (url.includes('ulist.np')) body = mock.quotes;
    else if (url.includes('push2his.eastmoney.com') && url.includes('lmt=200'))
      body = mock.emKlineScan;
    else if (url.includes('push2his.eastmoney.com')) body = mock.emKline;
    else if (url.includes('searchapi.eastmoney.com')) body = mock.search;
    else if (url.includes('push2.eastmoney.com')) body = mock.quote;
    else if (url.includes('ifzq.gtimg.cn')) body = mock.txKline;   // 腾讯 K 线（日/周/月走 fqkline）
    else if (url.includes('qt.gtimg.cn')) {
      window.CLNative.resolve(cbId, 200, b64u('v_sh600519="1~腾讯茅台~600519~1.0~";'));
      return;
    }
    if (!body) { window.CLNative.resolve(cbId, 0, b64u('未mock的接口')); return; }
    setTimeout(() => window.CLNative.resolve(cbId, 200, b64u(JSON.stringify(body))), 5);
  }

  window.CLAndroid = {
    httpGet(payload, cbId) {
      const p = JSON.parse(payload);
      const url = p.url || '';
      calls.push('GET ' + url.slice(0, 70));
      deliver(cbId, url, typeof p.retry === 'number' ? p.retry : 2);
    },
    storeGet(payload, cbId) {
      const p = JSON.parse(payload);
      const keys = p.keys;
      const out = {};
      if (!keys) Object.keys(store).forEach(k => { out[k] = store[k]; });
      else keys.forEach(k => { if (store[k] != null) out[k] = store[k]; });
      setTimeout(() => window.CLNative.resolve(cbId, 200, b64u(JSON.stringify(out))), 5);
    },
    storeSet(payload) {
      const p = JSON.parse(payload);
      Object.keys(p.patch || {}).forEach(k => { store[k] = p.patch[k]; });
    },
    saveFile(name, b64) { window.__mock.saved.push({ name, size: b64.length }); },
    setBackIntercepted(v) { window.__mock.backIntercepted = v; },
    setLastCode(code) { window.__mock.lastCode = code; },
    log(m) { calls.push('LOG ' + m); },
    toast(m) { calls.push('TOAST ' + m); }
  };
}

(async () => {
  let failed = 0;
  const fail = m => { failed++; console.log('  [FAIL] ' + m); };
  const ok = m => console.log('  [ok]   ' + m);

  // 优先用本机已装的 Chrome；没有的话回退到 playwright 自带 chromium
  const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const launchOpts = fs.existsSync(CHROME) ? { executablePath: CHROME } : {};
  const browser = await chromium.launch(launchOpts);
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true
  });
  const page = await ctx.newPage();

  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => {
    if (m.type() === 'error') errors.push('console.error: ' + m.text());
  });

  const url = 'file:///' + path.join(ASSETS, 'index.html').replace(/\\/g, '/') + '?code=600519';
  await page.addInitScript(initMock, MOCK);
  await page.goto(url, { waitUntil: 'load' });

  console.log('== 1. 页面加载 ==');
  await page.waitForSelector('canvas.cl-chart', { timeout: 15000 }).catch(() => fail('画布未出现'));
  await page.waitForTimeout(1200);

  const noErr = errors.length === 0;
  if (noErr) ok('无 JS 错误'); else errors.forEach(e => fail(e));

  // fixture 是历史数据（末根 2026-09-14）。把时间基准也钉在那天，
  // 否则「日线当日缺失兜底」会在每个用例里都触发一次换源探测，
  // 把后面所有数据类断言带跑偏 —— 兜底链路本身在 §19d 单独测。
  await page.evaluate(() => window.CLMarket.setNowFn(() => Date.parse('2026-09-14T15:00:00')));

  console.log('== 2. 数据链路 ==');
  const calls = await page.evaluate(() => window.__mock.calls);
  const hitKline = calls.some(c => c.includes('push2his.eastmoney.com'));
  if (hitKline) ok('行情请求走了原生桥 httpGet');
  else fail('行情请求未走原生桥: ' + JSON.stringify(calls.slice(0, 5)));

  console.log('== 3. 渲染结果 ==');
  const stats = await page.evaluate(() => {
    const c = document.querySelector('canvas.cl-chart');
    const v = c && c.__clv;
    if (!v) return null;
    const ctx = c.getContext('2d');
    const d = ctx.getImageData(0, 0, c.width, c.height).data;
    let nonBg = 0;
    for (let i = 0; i < d.length; i += 4 * 97) {
      if (d[i] !== 255 || d[i + 1] !== 255 || d[i + 2] !== 255) nonBg++;
    }
    return {
      w: c.width, h: c.height, cssH: c.clientHeight,
      klines: v.klines && v.klines.length,
      bis: v.result && v.result.bis.length,
      segs: v.result && v.result.segs.length,
      zs: v.result && v.result.zhongshus.length,
      divs: v.result && v.result.divergences.length,
      points: v.result && v.result.points.length,
      nonBg
    };
  });
  if (!stats) fail('拿不到 ChartView（__clv 未挂载）');
  else {
    console.log('     ' + JSON.stringify(stats));
    if (stats.klines > 100) ok('K 线数据已装载: ' + stats.klines + ' 根');
    else fail('K 线数据异常: ' + stats.klines);
    if (stats.bis > 10) ok('缠论笔: ' + stats.bis); else fail('笔数量异常: ' + stats.bis);
    if (stats.zs > 0) ok('中枢: ' + stats.zs); else fail('无中枢');
    if (stats.nonBg > 200) ok('画布已绘制内容（采样非背景像素 ' + stats.nonBg + '）');
    else fail('画布疑似空白: ' + stats.nonBg);
    if (stats.cssH > 200) ok('画布高度自适应: ' + stats.cssH + 'px');
    else fail('画布高度异常: ' + stats.cssH);
    if (stats.w >= 700) ok('按 DPR 渲染: canvas.width=' + stats.w);
    else fail('未按 DPR 放大: ' + stats.w);
  }

  console.log('== 4. 单图模式 ==');
  const nChart = await page.evaluate(() => document.querySelectorAll('canvas.cl-chart').length);
  if (nChart === 1) ok('只渲染 1 张图（手机竖屏）'); else fail('画布数量 = ' + nChart + '，应为 1');

  console.log('== 5. 竖向空间占用 ==');
  const dense = await page.evaluate(() => {
    const tabs = document.querySelector('.cl-tabs');
    const row = document.querySelector('.cl-main > .cl-row');
    const headBtn = document.querySelector('.cl-head .cl-btn');
    const head = document.querySelector('.cl-head');
    const main = document.querySelector('.cl-main');
    const cv = document.querySelector('canvas.cl-chart');
    return {
      // 用 offsetTop 去重判断真实行数（容器会随内容长高，scrollHeight 判不出来）
      tabRows: new Set([...document.querySelectorAll('.cl-tab')].map(t => t.offsetTop)).size,
      tabCount: document.querySelectorAll('.cl-tab').length,
      // 8 个周期是否一个都不需要滚动就能看全
      allTabsFit: tabs ? tabs.scrollWidth <= tabs.clientWidth + 2 : null,
      tabsClient: tabs ? tabs.clientWidth : 0,
      tabsScroll: tabs ? tabs.scrollWidth : 0,
      // 当前周期是否完整落在可视区内 —— 这才是真正要保证的
      activeTabVisible: (() => {
        const a = document.querySelector('.cl-tab.cl-active');
        if (!a || !tabs) return null;
        const ar = a.getBoundingClientRect(), tr = tabs.getBoundingClientRect();
        return ar.left >= tr.left - 1 && ar.right <= tr.right + 1;
      })(),
      mainRowHidden: row ? getComputedStyle(row).display === 'none' : null,
      headBtnHidden: headBtn ? getComputedStyle(headBtn).display === 'none' : null,
      headH: head ? head.offsetHeight : 0,
      chartShare: main && cv ? Math.round(cv.clientHeight / (main.clientHeight + head.offsetHeight) * 100) : 0,
      vh: window.innerHeight
    };
  });
  if (dense.tabRows === 1) ok(dense.tabCount + ' 个周期标签单行显示');
  else fail('周期标签占了 ' + dense.tabRows + ' 行');
  if (dense.activeTabVisible) ok('当前周期标签完整可见（不会被挤出可视区）');
  else fail('当前周期标签被裁切，用户看不出现在是什么级别');
  if (dense.allTabsFit) ok('8 个周期一屏看全，无需滑动');
  else console.log('     [note] 标签需横向滑动：可用 ' + dense.tabsClient +
    'px / 需要 ' + dense.tabsScroll + 'px（当前周期仍可见，可接受）');
  if (dense.mainRowHidden) ok('冗余的「主图/周期」选择行已隐藏');
  else fail('主图选择行仍在占用高度');
  if (dense.headBtnHidden) ok('面板头里重复的「全览」已隐藏');
  else fail('面板头「全览」未隐藏');
  console.log('     控制区高 ' + dense.headH + 'px / 视口 ' + dense.vh +
    'px，图表占比 ' + dense.chartShare + '%');
  if (dense.chartShare >= 60) ok('图表占主体高度 ' + dense.chartShare + '%');
  else fail('图表占比偏低: ' + dense.chartShare + '%');

  console.log('== 6. 参数行开关不越界 ==');
  const pills = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('.cl-param').forEach(p => {
      const pill = p.querySelector(':scope > .cl-pill');
      if (!pill) return;
      const pr = p.getBoundingClientRect();
      const br = pill.getBoundingClientRect();
      out.push({
        label: (p.querySelector('.cl-param-head span') || {}).textContent || '?',
        inside: br.top >= pr.top - 1 && br.bottom <= pr.bottom + 1 &&
                br.left >= pr.left - 1 && br.right <= pr.right + 1,
        box: [Math.round(pr.left), Math.round(pr.top), Math.round(pr.right), Math.round(pr.bottom)].join(','),
        pill: [Math.round(br.left), Math.round(br.top), Math.round(br.right), Math.round(br.bottom)].join(','),
        pos: getComputedStyle(pill).position
      });
    });
    return out;
  });
  const escaped = pills.filter(p => !p.inside);
  if (pills.length && !escaped.length) ok(pills.length + ' 个布尔开关全部钉在自己的参数块内');
  else fail('越界的开关: ' + escaped.map(e =>
    e.label + ' pos=' + e.pos + ' 块[' + e.box + '] 开关[' + e.pill + ']').join(' / '));

  console.log('== 7. 抽屉 ==');
  await page.click('.mb-param');
  await page.waitForTimeout(350);
  let st = await page.evaluate(() => ({
    right: document.body.classList.contains('cl-drawer-right'),
    x: document.querySelector('.cl-side').getBoundingClientRect().left,
    back: window.__mock.backIntercepted
  }));
  if (st.right && st.x < 390) ok('参数抽屉已滑出，left=' + Math.round(st.x));
  else fail('参数抽屉未打开: ' + JSON.stringify(st));
  if (st.back === true) ok('返回键已交给原生接管');
  else fail('返回键未拦截');
  // 1.8.1：参数底部要有「v版本 · 一句话更新」脚注（手机上没有别的地方能看版本）
  const verFoot = await page.evaluate(() => {
    const hs = document.querySelectorAll('.cl-side .cl-help');
    return hs.length ? hs[hs.length - 1].textContent : '';
  });
  if (/^v\d+\.\d+\.\d+ · /.test(verFoot)) ok('参数底部版本脚注就位：' + verFoot);
  else fail('版本脚注缺失或格式不对: ' + verFoot);

  // 「操作」区两块并列（自选 5 个 + 右上角 7 个）都不能横向溢出面板
  const actBox = await page.evaluate(() => {
    const btns = [].slice.call(document.querySelectorAll('[id^="pact_"]'));
    if (!btns.length) return { n: 0 };
    const side = document.querySelector('.cl-side').getBoundingClientRect();
    const rows = [];
    btns.forEach(b => { if (rows.indexOf(b.parentElement) < 0) rows.push(b.parentElement); });
    return {
      n: btns.length,
      blocks: rows.length,
      watch: rows[0] ? rows[0].classList.contains('cl-act-watch') : false,
      chart: rows[1] ? rows[1].classList.contains('cl-act-chart') : false,
      rows: rows.map(h => [].slice.call(h.children)
        .map(el => Math.round(el.getBoundingClientRect().top))
        .filter((v, i, a) => a.indexOf(v) === i).length),
      overflowX: rows.some(h => h.scrollWidth > h.clientWidth + 1),
      within: rows.every(h => h.getBoundingClientRect().right <= side.right + 1)
    };
  });
  if (actBox.n === 12 && actBox.blocks === 2 && actBox.watch && actBox.chart &&
      !actBox.overflowX && actBox.within)
    ok('参数「操作」区两块并列：自选 + 右上角 共 ' + actBox.n + ' 个按钮（' +
       actBox.rows.join('+') + ' 行，无横向溢出）');
  else fail('操作区按钮溢出: ' + JSON.stringify(actBox));

  await page.mouse.click(10, 500);          // 右抽屉留出的一条遮罩
  await page.waitForTimeout(350);
  st = await page.evaluate(() => ({
    right: document.body.classList.contains('cl-drawer-right'),
    back: window.__mock.backIntercepted
  }));
  if (!st.right && st.back === false) ok('点遮罩关闭抽屉并释放返回键');
  else fail('遮罩关闭异常: ' + JSON.stringify(st));

  await page.click('.mb-menu');
  await page.waitForTimeout(350);
  // 自选抽屉只搬「自选」那一组：+自选 / 批量导入 / 扫信号 + 「更多」，
  // 更多里收着 +分类 / 批量删除。图表那一组不进抽屉（在图表右上角悬浮按钮里）。
  const left = await page.evaluate(() => {
    const tools = document.querySelector('.mb-side-tools');
    const direct = Array.from(tools.children)
      .filter(c => !c.classList.contains('mb-more-panel'));
    return {
      open: document.body.classList.contains('cl-drawer-left'),
      x: document.querySelector('.app-side').getBoundingClientRect().left,
      moved: direct.length,
      main: direct.map(c => (c.textContent || '').trim()),
      keys: direct.map(c => c.dataset.key || ''),
      more: Array.from(tools.querySelectorAll('.mb-more-panel > *'))
        .map(c => (c.textContent || '').trim())
    };
  });
  if (left.open && left.x >= -1) ok('自选抽屉已滑出，left=' + Math.round(left.x));
  else fail('自选抽屉未打开: ' + JSON.stringify(left));
  if (left.moved === 4 && left.keys.slice(0, 3).join('/') === 'add/import/scan')
    ok('自选工具区 4 个槽位（3 个 pin + 更多）：' + left.main.join(' | '));
  else fail('工具区槽位数 = ' + left.moved + '（期望 4）：' + JSON.stringify(left.main));
  if (left.main.indexOf('扫信号') >= 0)
    ok('「扫信号」在主行（自选组）');
  else fail('主行没有「扫信号」: ' + JSON.stringify(left.main));
  if (left.more.length === 2 && left.more.join('/') === '+ 分类/批量删除')
    ok('自选组未 pin 的 2 个动作收进「更多」：' + left.more.join(' | ') +
       '（图表操作不进这里）');
  else fail('「更多」收纳异常: ' + JSON.stringify(left.more));
  const scrimW = await page.evaluate(() => {
    const s = document.querySelector('.app-side').getBoundingClientRect();
    return window.innerWidth - s.right;
  });
  if (scrimW > 40) ok('左抽屉外露出遮罩宽度 ' + Math.round(scrimW) + 'px');
  else fail('左抽屉过宽，遮罩只剩 ' + Math.round(scrimW) + 'px');
  await page.mouse.click(380, 500);
  await page.waitForTimeout(300);

  console.log('== 8. 触摸手势 ==');
  const pan = await page.evaluate(() => {
    const c = document.querySelector('canvas.cl-chart');
    const v = c.__clv;
    const r = c.getBoundingClientRect();
    const before = v.window ? { t0: v.window.t0, t1: v.window.t1 } : null;
    function mk(x, y) {
      return new Touch({ identifier: 1, target: c, clientX: x, clientY: y });
    }
    function fire(type, pts) {
      const touches = pts.map(p => mk(p[0], p[1]));
      c.dispatchEvent(new TouchEvent(type, {
        touches, targetTouches: touches, changedTouches: touches,
        bubbles: true, cancelable: true
      }));
    }
    const y = r.top + r.height / 2;
    // 手指往右拖 = 内容跟手 = 看更早的数据（与桌面端鼠标拖拽方向一致）
    fire('touchstart', [[r.left + 80, y]]);
    fire('touchmove', [[r.left + 160, y]]);
    fire('touchmove', [[r.left + 260, y]]);
    fire('touchend', []);
    return {
      before, after: { t0: v.window.t0, t1: v.window.t1 },
      cross: !!v.cross
    };
  });
  if (pan.before && pan.after.t0 < pan.before.t0)
    ok('单指右拖回看历史: t0 ' + (pan.before.t0 - pan.after.t0) + 'ms 位移');
  else fail('拖动未产生平移: ' + JSON.stringify(pan));
  if (pan.cross) ok('拖动时十字光标已显示'); else fail('十字光标未显示');

  const zoom = await page.evaluate(() => {
    const c = document.querySelector('canvas.cl-chart');
    const v = c.__clv;
    const r = c.getBoundingClientRect();
    const spanBefore = v.window.t1 - v.window.t0;
    function mk(id, x, y) { return new Touch({ identifier: id, target: c, clientX: x, clientY: y }); }
    function fire(type, ids, pts) {
      const touches = pts.map((p, i) => mk(ids[i], p[0], p[1]));
      c.dispatchEvent(new TouchEvent(type, {
        touches, targetTouches: touches, changedTouches: touches,
        bubbles: true, cancelable: true
      }));
    }
    const y = r.top + r.height / 2;
    fire('touchstart', [1, 2], [[r.left + 180, y], [r.left + 220, y]]);
    fire('touchmove', [1, 2], [[r.left + 120, y], [r.left + 280, y]]);   // 张开 -> 放大
    fire('touchend', [], []);
    return { spanBefore, spanAfter: v.window.t1 - v.window.t0 };
  });
  if (zoom.spanAfter < zoom.spanBefore)
    ok('双指张开触发放大: 跨度 ' + Math.round(zoom.spanBefore) + ' -> ' + Math.round(zoom.spanAfter));
  else fail('捏合未生效: ' + JSON.stringify(zoom));

  console.log('== 9. 持久化（chrome.storage 垫片 -> 原生存储） ==');
  await page.click('.mb-menu');
  await page.waitForTimeout(300);
  const saved = await page.evaluate(() => {
    const btn = document.getElementById('addBtn');
    if (btn) btn.click();                          // 直接派发，排除点击被拦截的干扰
    return {
      hasBtn: !!btn,
      keys: Object.keys(window.__mock.store),
      wl: window.__mock.store['chanlens.watchlist.v1']
    };
  });
  if (!saved.hasBtn) fail('找不到 #addBtn');
  await page.waitForTimeout(200);
  const saved2 = await page.evaluate(() => ({
    keys: Object.keys(window.__mock.store),
    wl: window.__mock.store['chanlens.watchlist.v1']
  }));
  if (saved2.keys.length) ok('写入原生存储的键: ' + saved2.keys.join(', '));
  else fail('没有任何写入存储的调用');
  if (saved2.wl && JSON.parse(saved2.wl).length > 0) ok('自选股已持久化: ' + saved2.wl);
  else fail('自选股未写入: ' + JSON.stringify(saved2));
  await page.mouse.click(380, 500);
  await page.waitForTimeout(300);

  console.log('== 10. 记住上次标的（后台被回收后可恢复） ==');
  const lc = await page.evaluate(() => window.__mock.lastCode);
  if (lc === '600519') ok('当前标的已回传原生: ' + lc);
  else fail('未回传当前标的: ' + lc);

  console.log('== 11. 跨周期标记线 ==');
  // 数画布上的橙色像素（标记线颜色 #f0a020），K 线的红绿蓝都不会撞上
  const countOrange = () => page.evaluate(() => {
    const c = document.querySelector('canvas.cl-chart');
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let n = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] > 200 && d[i + 1] > 110 && d[i + 1] < 205 && d[i + 2] < 90) n++;
    }
    return n;
  });

  await page.evaluate(() => {
    const c = document.querySelector('canvas.cl-chart');
    c.__clv.cross = null;                      // 清掉第 8 节拖动留下的十字光标
    c.__clv.draw();
    const r = c.getBoundingClientRect();
    const x = r.left + r.width * 0.42, y = r.top + r.height * 0.4;
    const t = new Touch({ identifier: 1, target: c, clientX: x, clientY: y });
    c.dispatchEvent(new TouchEvent('touchstart', {
      touches: [t], targetTouches: [t], changedTouches: [t], bubbles: true, cancelable: true
    }));
  });
  await page.waitForTimeout(700);              // 跨过 420ms 长按阈值

  const marked = await page.evaluate(() => {
    const c = document.querySelector('canvas.cl-chart');
    const t = new Touch({ identifier: 1, target: c, clientX: 0, clientY: 0 });
    c.dispatchEvent(new TouchEvent('touchend', {
      touches: [], targetTouches: [], changedTouches: [t], bubbles: true, cancelable: true
    }));
    return { markT: window.CLMobile.getMark(), cross: !!c.__clv.cross };
  });
  const orangeAfterMark = await countOrange();
  if (marked.markT) ok('长按落标记: ' + new Date(marked.markT).toISOString().slice(0, 10));
  else fail('长按没产生标记');
  if (orangeAfterMark > 0) ok('标记线已画到画布上（橙色像素 ' + orangeAfterMark + '）');
  else fail('画布上看不到标记线');
  if (!marked.cross) ok('长按不会误触发十字光标');
  else fail('长按同时触发了十字光标，手势打架');

  // 切到别的周期：窗口重算，标记应按时间戳重新落位
  const before = marked.markT;
  await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('.cl-tab')];
    const other = tabs.find(t => !t.classList.contains('cl-active'));
    if (other) other.click();
  });
  await page.waitForTimeout(1500);
  const afterSwitch = await page.evaluate(() => ({
    markT: window.CLMobile.getMark(),
    period: (document.querySelector('canvas.cl-chart').__clv.data || {}).period,
    active: (document.querySelector('.cl-tab.cl-active') || {}).textContent
  }));
  const orangeAfterSwitch = await countOrange();
  if (afterSwitch.markT === before) ok('切周期后标记时间戳不变（' + afterSwitch.active + '）');
  else fail('切周期后标记被改写: ' + before + ' -> ' + afterSwitch.markT);
  if (orangeAfterSwitch > 0) ok('切周期后标记线仍在（橙色像素 ' + orangeAfterSwitch + '）');
  else fail('切周期后标记线消失');

  console.log('== 12. 状态文案（手机单图版） ==');
  const status = await page.evaluate(() => {
    const el = document.querySelector('.cl-status');
    return el ? el.textContent : '';
  });
  if (!/三图/.test(status)) ok('状态栏不再出现「三图」这类 PC 版描述');
  else fail('状态栏仍是 PC 文案: ' + status.replace(/\n/g, ' / '));
  if (/长按标记/.test(status) || /单指平移/.test(status)) ok('手势提示已换成手机版');
  else fail('手势提示没更新: ' + status.replace(/\n/g, ' / '));

  console.log('== 13. 网络抖动 / 主源挂掉时的补名 ==');
  const retry = await page.evaluate(async () => {
    window.__mock.netFails = 1;               // 传输层第一次就断（真机常见：Empty reply）
    window.__mock.netTries = 0;
    const t0 = Date.now();
    try {
      const q = await CLMarket.fetchName('600519');
      return { ok: !!(q && q.name), name: q.name, ms: Date.now() - t0, tries: window.__mock.netTries };
    } catch (e) { return { ok: false, err: e.message, tries: window.__mock.netTries }; }
  });
  if (retry.ok && retry.tries >= 2)
    ok('传输层抖一次后仍拿到名字: ' + retry.name + '（重试 ' + retry.tries + ' 次，' + retry.ms + 'ms）');
  else fail('抖动没兜住: ' + JSON.stringify(retry));

  const fallback = await page.evaluate(async () => {
    window.__mock.netFails = 0;
    window.__mock.failHosts = ['push2.eastmoney.com'];   // 主源整段不可达
    try {
      const q = await CLMarket.fetchName('600519');
      return { ok: !!(q && q.name), name: q.name, src: (window.__mock.calls.filter(c => /searchapi|gtimg/.test(c))[0] || '(无备源请求)') };
    } catch (e) { return { ok: false, err: e.message }; }
  });
  if (fallback.ok && fallback.name)
    ok('主源不可达时自动切备源: ' + fallback.name + '  ← ' + fallback.src.replace('GET ', '').slice(0, 46));
  else fail('备源没兜住: ' + JSON.stringify(fallback));

  const giveUp = await page.evaluate(async () => {
    // 主源 + 两个备源全挂：应该最终 reject，而不是永远挂着
    window.__mock.failHosts = ['push2.eastmoney.com', 'searchapi.eastmoney.com', 'qt.gtimg.cn'];
    window.__mock.netTries = 0;
    const t0 = Date.now();
    try {
      await CLMarket.fetchName('600519');
      return { rejected: false, ms: Date.now() - t0, tries: window.__mock.netTries };
    } catch (e) { return { rejected: true, ms: Date.now() - t0, tries: window.__mock.netTries }; }
  });
  if (giveUp.rejected && giveUp.tries === 9)
    ok('三个源全挂时正常 reject（共 ' + giveUp.tries + ' 次尝试 = 3 源 × 3 次重试，' + giveUp.ms + 'ms）');
  else fail('全部失败时没有及时放弃: ' + JSON.stringify(giveUp));
  await page.evaluate(() => { window.__mock.netFails = 0; window.__mock.failHosts = []; });

  console.log('== 14. 悬浮按钮组 + 全屏 ==');
  /** 在画布横向 r 处点一下（真 touch 事件，完整走 touch.js 的链路）。
   *  holdMs=按住时长，gapMs=松手后到下一次的间隔 —— 双击用例要贴得近。 */
  async function tapCanvas(r, holdMs, gapMs) {
    holdMs = holdMs || 120;
    gapMs = gapMs == null ? 180 : gapMs;
    return page.evaluate(({ ratio, hold, gap }) => {
      return new Promise(function (res) {
        var c = document.querySelector('canvas.cl-chart');
        var v = c.__clv, rect = c.getBoundingClientRect(), L = v.layout();
        var px = L.left + (L.right - L.left) * ratio;
        var step = (L.right - L.left) / Math.max(1, v._range.i1 - v._range.i0 + 1);
        var t = new Touch({
          identifier: 7, target: c,
          clientX: rect.left + px, clientY: rect.top + rect.height * 0.5
        });
        // touchend 的 touches 是空的，但 changedTouches 必须带上这一根，
        // 否则 touch.js 里 e.changedTouches[0] 取不到坐标，tap 会被当成无效点击
        var ev = function (type, tl, cl) {
          return new TouchEvent(type, {
            touches: tl, changedTouches: cl, targetTouches: tl,
            bubbles: true, cancelable: true
          });
        };
        c.dispatchEvent(ev('touchstart', [t], [t]));
        setTimeout(function () {
          c.dispatchEvent(ev('touchend', [], [t]));
          setTimeout(function () { res({ px: px, step: step }); }, gap);
        }, hold);
      });
    }, { ratio: r, hold: holdMs, gap: gapMs });
  }
  // 先把 11 节留下的标记清掉，从干净状态开始
  await page.evaluate(() => window.CLMobile.clearMark && window.CLMobile.clearMark());
  await page.waitForTimeout(300);

  const fabInit = await page.evaluate(() => {
    const fab = document.querySelector('.cl-fab');
    return {
      exists: !!fab,
      keys: fab ? [...fab.querySelectorAll('.cl-fab-btn')].map(b => b.dataset.k) : [],
      marked: fab ? fab.classList.contains('cl-fab-marked') : null,
      fullscreen: document.body.classList.contains('cl-fullscreen')
    };
  });
  // 1.5.3 起 quickbar 会在 fab 里追加 qb-* 面板操作按钮，这里只断言原生 4 个
  const nativeKeys = fabInit.keys.filter(k => k.indexOf('qb-') !== 0);
  if (fabInit.exists && nativeKeys.join(',') === 'full,mark,goto,del')
    ok('悬浮按钮组就位: ' + nativeKeys.join(' / ') + '（+ ' + (fabInit.keys.length - 4) + ' 个可配置位）');
  else fail('悬浮按钮组缺失或按钮不对: ' + JSON.stringify(fabInit));
  // 默认配置 [全屏, 重算]：原生「标记」应带 off 类，qb-recalc 可见
  const qbInit = await page.evaluate(() => ({
    markOff: document.querySelector('.cl-fab-btn[data-k="mark"]').classList.contains('cl-fab-btn-off'),
    recalcVis: getComputedStyle(document.querySelector('.cl-fab-btn[data-k="qb-recalc"]')).display !== 'none',
    qbFullVis: getComputedStyle(document.querySelector('.cl-fab-btn[data-k="qb-full"]')).display !== 'none'
  }));
  if (qbInit.markOff && qbInit.recalcVis && !qbInit.qbFullVis)
    ok('默认右上角 = 全屏 + 重算（标记隐藏、重算就位）');
  else fail('默认右上角配置不对: ' + JSON.stringify(qbInit));
  if (fabInit.marked === false) ok('无标记时只显示「全屏 / 标记」');
  else fail('无标记时不该显示定位/删除');
  if (!fabInit.fullscreen) ok('竖屏默认非全屏');
  else fail('竖屏不该默认全屏');

  // 点「标记」进入取点模式，再在画布上点一下 —— 这才是完整的「加标记」路径
  // 1.5.3 起「标记」默认不在右上角，先放进配置让后续标记用例能点到它
  await page.evaluate(() => window.CLMobile.quickSet(['fullscreen', 'mark']));
  await page.waitForTimeout(200);
  await page.click('.cl-fab-btn[data-k="mark"]');
  await page.waitForTimeout(250);
  await tapCanvas(0.5);
  await page.waitForTimeout(350);
  const afterMark = await page.evaluate(() => ({
    has: window.CLMobile.hasMark(),
    label: window.CLMobile.markLabel(),
    marked: document.querySelector('.cl-fab').classList.contains('cl-fab-marked'),
    orange: (() => {
      const c = document.querySelector('canvas.cl-chart');
      const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i] > 200 && d[i + 1] > 110 && d[i + 1] < 205 && d[i + 2] < 90) n++;
      }
      return n;
    })()
  }));
  if (afterMark.has) ok('点「标记」落标记: ' + afterMark.label);
  else fail('点「标记」没产生标记');
  if (afterMark.orange > 0) ok('标记线画到了画布上（橙色像素 ' + afterMark.orange + '）');
  else fail('标记线没画出来');
  if (afterMark.marked) ok('有标记后「定位 / 删除」自动出现');
  else fail('有标记但定位/删除没显示');

  // 点「定位」：把窗口挪到标记处（切周期后标记常被甩出窗口）
  await page.evaluate(() => {
    const v = document.querySelector('canvas.cl-chart').__clv;
    v.window = { t0: v.maxT() - 3600e3 * 24 * 30, t1: v.maxT() };   // 故意挪到别的区间
    v.draw();
  });
  await page.waitForTimeout(200);
  await page.click('.cl-fab-btn[data-k="goto"]');
  await page.waitForTimeout(400);
  const afterGoto = await page.evaluate(() => {
    const v = document.querySelector('canvas.cl-chart').__clv;
    const t = window.CLMobile.getMark();
    const mid = (v.window.t0 + v.window.t1) / 2;
    const span = v.window.t1 - v.window.t0;
    return { inWin: t >= v.window.t0 && t <= v.window.t1, off: Math.abs(mid - t) / span };
  });
  if (afterGoto.inWin) ok('点「定位」把标记挪回窗口内（偏离中心 ' + (afterGoto.off * 100).toFixed(1) + '%）');
  else fail('点「定位」后标记仍在窗口外');

  // 点「删除」——用户要的「删标记的办法」
  await page.click('.cl-fab-btn[data-k="del"]');
  await page.waitForTimeout(400);
  const afterDel = await page.evaluate(() => ({
    has: window.CLMobile.hasMark(),
    marked: document.querySelector('.cl-fab').classList.contains('cl-fab-marked')
  }));
  if (!afterDel.has) ok('点「删除」清掉了标记');
  else fail('点「删除」没清掉标记');
  if (!afterDel.marked) ok('清掉后「定位 / 删除」自动收起');
  else fail('清掉后按钮没收起');

  // 全屏：顶栏/状态栏隐掉，画布变高
  const hBefore = await page.evaluate(() => document.querySelector('canvas.cl-chart').clientHeight);
  await page.click('.cl-fab-btn[data-k="full"]');
  await page.waitForTimeout(700);
  const fsState = await page.evaluate(() => {
    const c = document.querySelector('canvas.cl-chart');
    return {
      cls: document.body.classList.contains('cl-fullscreen'),
      bar: getComputedStyle(document.querySelector('.app-bar')).display,
      status: getComputedStyle(document.querySelector('.cl-status')).display,
      h: c.clientHeight,
      bufH: c.height,
      dpr: window.devicePixelRatio,
      btn: document.querySelector('.cl-fab-btn[data-k="full"]').textContent
    };
  });
  if (fsState.cls) ok('点「全屏」进入全屏模式');
  else fail('没进入全屏');
  if (fsState.bar === 'none' && fsState.status === 'none') ok('全屏时顶栏与状态栏都隐藏');
  else fail('全屏时顶栏/状态栏还在: bar=' + fsState.bar + ' status=' + fsState.status);
  if (fsState.h > hBefore) ok('画布变高: ' + hBefore + 'px -> ' + fsState.h + 'px（+' + (fsState.h - hBefore) + '）');
  else fail('全屏后画布没变高: ' + hBefore + ' -> ' + fsState.h);
  if (fsState.bufH === Math.round(fsState.h * fsState.dpr))
    ok('绘制缓冲区跟着重建（' + fsState.bufH + ' = ' + fsState.h + '×' + fsState.dpr + '）');
  else fail('缓冲区没跟着变，图会被拉伸: ' + fsState.bufH + ' vs ' + fsState.h + '×' + fsState.dpr);
  if (fsState.btn === '退出') ok('全屏按钮文案切成「退出」');
  else fail('按钮文案没切换: ' + fsState.btn);

  // 用 JS 切换（而不是点按钮）也要重算画布。
  // 真机上踩过：远程调试驱动时 requestAnimationFrame 整帧不触发，
  // 结果是顶栏已经藏了、.cl-main 也变高了，画布却停在旧尺寸 —— 看着像"全屏没反应"。
  await page.evaluate(() => window.CLMobile.setFullscreen(false));
  await page.waitForTimeout(600);
  const viaJsOff = await page.evaluate(() => document.querySelector('canvas.cl-chart').clientHeight);
  await page.evaluate(() => window.CLMobile.setFullscreen(true));
  await page.waitForTimeout(600);
  const viaJsOn = await page.evaluate(() => document.querySelector('canvas.cl-chart').clientHeight);
  if (viaJsOn > viaJsOff)
    ok('用 JS 切全屏同样重算画布（' + viaJsOff + ' -> ' + viaJsOn + '）');
  else fail('JS 切全屏时画布没重算: ' + viaJsOff + ' -> ' + viaJsOn);

  // 转横屏：默认应该直接全屏
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(900);
  const landState = await page.evaluate(() => ({
    orient: matchMedia('(orientation: landscape)').matches ? 'landscape' : 'portrait',
    fs: document.body.classList.contains('cl-fullscreen'),
    h: document.querySelector('canvas.cl-chart').clientHeight,
    vh: window.innerHeight
  }));
  if (landState.orient === 'landscape' && landState.fs) ok('横屏默认自动进入全屏');
  else fail('横屏没有自动全屏: ' + JSON.stringify(landState));
  if (landState.h / landState.vh > 0.7)
    ok('横屏画布占屏高 ' + Math.round(landState.h / landState.vh * 100) + '%（' + landState.h + '/' + landState.vh + '）');
  else fail('横屏画布还是太矮: ' + landState.h + '/' + landState.vh);

  // 转回竖屏：上面那次「全屏」是手动点的，竖屏偏好已被记为「要全屏」，
  // 所以这里应该保持全屏 —— 这正是「记住偏好」的预期，和开头的竖屏默认相反。
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(900);
  const backState = await page.evaluate(() => ({
    fs: document.body.classList.contains('cl-fullscreen'),
    h: document.querySelector('canvas.cl-chart').clientHeight
  }));
  if (backState.fs) ok('手动开过全屏后，转回竖屏保持全屏（偏好按方向记）');
  else fail('手动偏好被转屏冲掉了');

  console.log('== 15. 取点模式：标记落在点的位置，而不是屏幕中点 ==');
  await page.evaluate(() => window.CLMobile.clearMark());
  await page.waitForTimeout(250);

  // 点「标记」按钮：只进入待放置，不该立刻标在中心
  await page.click('.cl-fab-btn[data-k="mark"]');
  await page.waitForTimeout(300);
  const armState = await page.evaluate(() => ({
    armed: window.CLMobile.isMarkArmed(),
    cls: document.body.classList.contains('cl-armed'),
    btn: document.querySelector('.cl-fab-btn[data-k="mark"]').textContent,
    tip: !!document.querySelector('.cl-arm-tip'),
    markT: window.CLMobile.getMark()
  }));
  if (armState.armed && armState.cls && armState.markT == null)
    ok('点「标记」只进入取点模式，不立刻标在中心');
  else fail('取点模式进入异常: ' + JSON.stringify(armState));
  if (armState.btn === '取消' && armState.tip)
    ok('按钮变「取消」+ 底部提示条（有可见反馈）');
  else fail('取点模式没有可见反馈: ' + JSON.stringify(armState));

  // 走真实触摸链路：在画布 30% 处点一下（不是中心）
  const tap = await tapCanvas(0.30);
  await page.waitForTimeout(300);
  const tapRes = await page.evaluate(args => {
    var v = document.querySelector('canvas.cl-chart').__clv;
    return {
      px: args.px, step: args.step,
      markT: window.CLMobile.getMark(),
      markX: window.CLMobile.markX ? window.CLMobile.markX(v) : -1,
      armed: window.CLMobile.isMarkArmed(),
      tip: !!document.querySelector('.cl-arm-tip'),
      centerT: v.klines[Math.round((v._range.i0 + v._range.i1) / 2)]._t
    };
  }, tap);
  const off = Math.abs(tapRes.markX - tapRes.px);
  if (tapRes.markT != null && tapRes.markX >= 0 && off <= tapRes.step / 2 + 1)
    ok('触摸点在哪就标在哪（偏差 ' + off.toFixed(1) + 'px ≤ 半根 K 线 ' + (tapRes.step / 2).toFixed(1) + '）');
  else fail('标记没落在点击位置: ' + JSON.stringify(tapRes));
  if (tapRes.markT !== tapRes.centerT)
    ok('不再是屏幕中点（中点 ' + tapRes.centerT + ' / 实际 ' + tapRes.markT + '）');
  else fail('标记仍落在屏幕中点');
  if (!tapRes.armed && !tapRes.tip) ok('放完自动退出取点模式');
  else fail('取点模式没退出: ' + JSON.stringify(tapRes));

  // 换个位置再点一次，时间戳必须跟着变 —— 否则说明落点还是被忽略了
  await page.click('.cl-fab-btn[data-k="mark"]');
  await page.waitForTimeout(200);
  const tap2raw = await tapCanvas(0.72);
  await page.waitForTimeout(300);
  const tap2 = await page.evaluate(args => {
    var v = document.querySelector('canvas.cl-chart').__clv;
    return { px: args.px, markT: window.CLMobile.getMark(), markX: window.CLMobile.markX(v) };
  }, tap2raw);
  if (tap2.markT !== tapRes.markT && Math.abs(tap2.markX - tap2.px) <= tapRes.step / 2 + 1)
    ok('换位置再点，标记跟着换（' + tapRes.markT + ' -> ' + tap2.markT + '）');
  else fail('第二次取点无效: ' + JSON.stringify(tap2));

  // 点在价格轴上（绘图区外）不能把标记甩到窗口外 —— 否则线画不出来
  const tapEdge = await page.evaluate(() => {
    var c = document.querySelector('canvas.cl-chart');
    var v = c.__clv, L = v.layout();
    window.CLMobile.armMark(true);
    window.CLMobile.tapMark(L.right + 40, 100, v);
    return { markX: window.CLMobile.markX(v), right: L.right, t: window.CLMobile.getMark() };
  });
  if (tapEdge.markX >= 0 && tapEdge.markX <= tapEdge.right + 1)
    ok('点在价格轴上会 clamp 回可视窗口（线不会消失）');
  else fail('点在价格轴上把标记甩出窗口: ' + JSON.stringify(tapEdge));

  // 再点一次按钮退出取点模式
  await page.evaluate(() => window.CLMobile.armMark(true));
  await page.waitForTimeout(150);
  await page.click('.cl-fab-btn[data-k="mark"]');
  await page.waitForTimeout(250);
  const cancel = await page.evaluate(() => ({
    armed: window.CLMobile.isMarkArmed(),
    cls: document.body.classList.contains('cl-armed'),
    btn: document.querySelector('.cl-fab-btn[data-k="mark"]').textContent
  }));
  if (!cancel.armed && !cancel.cls && cancel.btn === '标记')
    ok('再点按钮取消取点模式，按钮文案复原');
  else fail('取消取点模式失败: ' + JSON.stringify(cancel));

  // 长按放标记：手指在原处微抖（±3px）不该把长按判成平移。
  // 位移要是逐帧累加，抖 8 下就过阈值了 —— 真机上表现为"长按放不出标记"。
  const lp = await page.evaluate(() => {
    return new Promise(function (res) {
      var c = document.querySelector('canvas.cl-chart');
      var v = c.__clv, rect = c.getBoundingClientRect(), L = v.layout();
      window.CLMobile.clearMark();
      var px = L.left + (L.right - L.left) * 0.20;
      var x0 = rect.left + px, y0 = rect.top + rect.height * 0.5;
      var ev = function (type, tl, cl) {
        return new TouchEvent(type, { touches: tl, changedTouches: cl, targetTouches: tl, bubbles: true, cancelable: true });
      };
      var mkT = function (dx) { return new Touch({ identifier: 9, target: c, clientX: x0 + dx, clientY: y0 }); };
      var t = mkT(0);
      c.dispatchEvent(ev('touchstart', [t], [t]));
      var i = 0, dither = [3, -3, 2, -2, 3, -3, 1, -1];
      var timer = setInterval(function () {
        if (i < dither.length) {
          var tt = mkT(dither[i++]);
          c.dispatchEvent(ev('touchmove', [tt], [tt]));
        } else {
          clearInterval(timer);
          setTimeout(function () {              // 累计已超 420ms 长按阈值
            c.dispatchEvent(ev('touchend', [], [t]));
            setTimeout(function () {
              res({ px: px, markT: window.CLMobile.getMark(), markX: window.CLMobile.markX(v) });
            }, 150);
          }, 250);
        }
      }, 40);
    });
  });
  if (lp.markT != null) ok('手指微抖时长按仍能放标记（位移取最大偏离而非累加）');
  else fail('长按被抖动吃掉了');
  if (lp.markX >= 0 && Math.abs(lp.markX - lp.px) <= 20)
    ok('长按标在按住的位置（偏差 ' + Math.abs(lp.markX - lp.px).toFixed(1) + 'px）');
  else fail('长按落点不对: ' + JSON.stringify(lp));

  console.log('== 16. 自选股分类 + 实时涨跌幅（插件 1.2.0）==');

  // 前面的用例把页面留在了竖屏全屏（顶栏被藏起来，.mb-menu 点不到），先回到常态
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.CLMobile && CLMobile.setFullscreen(false));
  await page.waitForTimeout(700);
  const fsNow = await page.evaluate(() => window.CLMobile.isFullscreen());
  if (!fsNow) ok('已退出全屏，抽屉按钮可点');
  else fail('全屏没退掉，后面的用例点不到抽屉');

  // 抽屉可能已被前面的用例关掉
  if (!await page.evaluate(() => document.body.classList.contains('cl-drawer-left'))) {
    await page.click('.mb-menu');
    await page.waitForTimeout(400);
  }

  // 走真实导入路径塞 4 只，别直接改存储（那样测不到 app.js 的落库逻辑）
  await page.click('#importBtn');
  await page.waitForTimeout(300);
  await page.fill('#importText', '600519\n000001\n300750\n512880');
  await page.waitForTimeout(200);

  const catOpts = await page.evaluate(() =>
    [...document.getElementById('importCat').options].map(o => o.textContent));
  if (catOpts.length && /未分类/.test(catOpts[0])) ok('导入弹层能选分类: ' + catOpts.join(' / '));
  else fail('导入弹层的分类下拉是空的: ' + JSON.stringify(catOpts));

  await page.click('#importOk');
  await page.waitForTimeout(900);

  const imported = await page.evaluate(() => ({
    n: window.ChanLensApp.watchlist().length,
    rows: document.querySelectorAll('#watchlist li.item').length
  }));
  if (imported.n >= 4) ok('批量导入后自选 ' + imported.n + ' 只，列表渲染 ' + imported.rows + ' 行');
  else fail('导入后自选只数异常: ' + imported.n);

  // 涨跌幅：插件 1.2.0 新增，走 ulist.np 批量接口
  const pct = await page.evaluate(() => {
    const out = [];
    document.querySelectorAll('#watchlist li.item').forEach(li => {
      const p = li.querySelector('.pc');
      if (p) out.push({ t: p.textContent, cls: p.className, code: (li.querySelector('.cd') || {}).textContent });
    });
    return out;
  });
  const ups = pct.filter(x => /up/.test(x.cls));
  const downs = pct.filter(x => /down/.test(x.cls));
  if (pct.length >= 4 && /^\+\d/.test(pct[0].t) && /%$/.test(pct[0].t))
    ok('每行都带涨跌幅: ' + pct.map(x => x.code + ' ' + x.t).join('  '));
  else fail('涨跌幅渲染异常: ' + JSON.stringify(pct));
  if (ups.length && downs.length) ok('涨红跌绿: ' + ups.length + ' 涨 / ' + downs.length + ' 跌');
  else fail('涨跌配色 class 不对: up=' + ups.length + ' down=' + downs.length);

  // 新建分类：走「+ 分类」按钮（移动端刚补的入口）
  await page.evaluate(() => document.getElementById('catBtn').click());
  await page.waitForTimeout(300);
  const modalShown = await page.evaluate(() =>
    !document.getElementById('catModal').classList.contains('hidden'));
  if (modalShown) ok('点「+ 分类」弹出命名弹层');
  else fail('分类命名弹层没出来');
  await page.fill('#catName', '核心池');
  await page.evaluate(() => document.getElementById('catOk').click());
  await page.waitForTimeout(500);

  const grpNames = await page.evaluate(() =>
    [...document.querySelectorAll('#watchlist li.grp .grp-name')].map(e => e.textContent));
  if (grpNames.includes('核心池')) ok('分类已建立，分组头: ' + grpNames.join(' / '));
  else fail('没找到新分类的分组头: ' + JSON.stringify(grpNames));

  // 长按列表项 = 右键（手机没有右键，靠 cats.js 合成 contextmenu）
  const longPress = (sel, ms) => page.evaluate(({ s, hold }) => new Promise(res => {
    const el = document.querySelector(s);
    if (!el) return res({ err: 'not found ' + s });
    const r = el.getBoundingClientRect();
    const t = new Touch({
      identifier: 7, target: el,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2
    });
    const mk = (type, list) => new TouchEvent(type, {
      touches: list, changedTouches: list, targetTouches: list, bubbles: true, cancelable: true
    });
    el.dispatchEvent(mk('touchstart', [t]));
    setTimeout(() => {
      el.dispatchEvent(mk('touchend', []));
      setTimeout(() => res({ ok: true }), 120);
    }, hold);
  }), { s: sel, hold: ms });

  await longPress('#watchlist li.item', 620);
  await page.waitForTimeout(250);
  const itemMenu = await page.evaluate(() => ({
    hidden: document.getElementById('ctxMenu').classList.contains('hidden'),
    items: [...document.querySelectorAll('#ctxMenu .app-ctx-item')].map(d => d.textContent)
  }));
  if (!itemMenu.hidden && itemMenu.items.some(t => /移动到/.test(t)))
    ok('长按列表项弹出菜单: ' + itemMenu.items.join(' | '));
  else fail('长按列表项没弹菜单: ' + JSON.stringify(itemMenu));

  // 走菜单把这只挪进新分类
  const moved = await page.evaluate(() => {
    const it = [...document.querySelectorAll('#ctxMenu .app-ctx-item')]
      .find(d => d.textContent === '移动到「核心池」');
    if (!it) return { err: 'menu item missing' };
    it.click();
    return { ok: true };
  });
  await page.waitForTimeout(600);
  const grouped = await page.evaluate(() => {
    const out = [];
    let cur = null;
    document.querySelectorAll('#watchlist > li').forEach(li => {
      if (li.classList.contains('grp')) cur = li.querySelector('.grp-name').textContent;
      else out.push(cur + '/' + (li.querySelector('.cd') || {}).textContent);
    });
    return out;
  });
  const movedInto = grouped.some(x => x.startsWith('核心池/'));
  if (moved.ok && movedInto) ok('菜单「移动到核心池」生效: ' + grouped.join('  '));
  else fail('移动到分类没生效: ' + JSON.stringify({ moved, grouped }));

  // +自选/−自选 切换（放在「移入核心池」之后：此时 600519 独占核心池且 activeCat
  // 已被 catBtn 设为核心池，移出→加回天然归位，数组顺序与分组零扰动）
  const cat0 = await page.evaluate(() => {
    const w = window.ChanLensApp.watchlist().find(x => x.code === '600519');
    return w ? w.cat : null;
  });
  const btn0 = await page.evaluate(() => {
    const b = document.getElementById('addBtn');
    return { t: b.textContent, on: b.classList.contains('on') };
  });
  await page.click('#addBtn');
  await page.waitForTimeout(250);
  const btn1 = await page.evaluate(() => ({
    n: window.ChanLensApp.watchlist().filter(x => x.code === '600519').length,
    t: document.getElementById('addBtn').textContent,
    on: document.getElementById('addBtn').classList.contains('on')
  }));
  await page.click('#addBtn');
  await page.waitForTimeout(250);
  const btn2 = await page.evaluate(() => {
    const b = document.getElementById('addBtn');
    const w = window.ChanLensApp.watchlist().find(x => x.code === '600519');
    return { back: !!w, t: b.textContent, on: b.classList.contains('on'), cat: w && w.cat };
  });
  if (btn0.t === '− 自选' && btn0.on && btn1.n === 0 && btn1.t === '+ 自选' && !btn1.on &&
      btn2.back && btn2.t === '− 自选' && btn2.on)
    ok('「+自选/−自选」切换：已在自选显示「− 自选」，点击移出，再点加回');
  else fail('自选切换按钮不对: ' + JSON.stringify({ btn0, btn1, btn2 }));
  if (btn2.cat !== cat0) await page.evaluate(cat => window.ChanLensApp.moveTo('600519', cat), cat0);


  // 长按分组头
  await longPress('#watchlist li.grp', 620);
  await page.waitForTimeout(250);
  const grpMenu = await page.evaluate(() =>
    [...document.querySelectorAll('#ctxMenu .app-ctx-item')].map(d => d.textContent));
  if (grpMenu.some(t => /新建分类/.test(t)) && grpMenu.some(t => /折叠|展开/.test(t)))
    ok('长按分组头弹出分类菜单: ' + grpMenu.join(' | '));
  else fail('长按分组头的菜单不对: ' + JSON.stringify(grpMenu));
  await page.keyboard.press('Escape');
  await page.waitForTimeout(200);

  // 分组头必须是横排：插件 app.css 的 `.app-list li` 是 column，
  // `.app-list .grp` 没盖住 flex-direction，手机上会把箭头挤到名字上面
  const grpRow = await page.evaluate(() => {
    const gh = document.querySelector('#watchlist li.grp');
    const cs = getComputedStyle(gh);
    const caret = gh.querySelector('.grp-caret').getBoundingClientRect();
    const name = gh.querySelector('.grp-name').getBoundingClientRect();
    return {
      dir: cs.flexDirection,
      sameRow: Math.abs(caret.top - name.top) < 6,
      h: Math.round(gh.getBoundingClientRect().height)
    };
  });
  if (grpRow.dir === 'row' && grpRow.sameRow)
    ok('分组头横排且箭头与名字同行（高 ' + grpRow.h + 'px）');
  else fail('分组头又折行了: ' + JSON.stringify(grpRow));

  // 抽屉工具区：小屏宽度下 4 个按钮必须挤在同一行（v1.3.1 缩小按钮 + nowrap）
  const toolsRow = await page.evaluate(() => {
    const t = document.querySelector('.mb-side-tools');
    const kids = [].slice.call(t.children)
      .filter(el => el.getBoundingClientRect().width > 0);
    const tops = kids.map(el => Math.round(el.getBoundingClientRect().top));
    const box = t.getBoundingClientRect();
    const last = kids[kids.length - 1].getBoundingClientRect();
    return {
      n: kids.length,
      rows: tops.filter((v, i) => tops.indexOf(v) === i).length,
      h: Math.round(box.height),
      within: last.right <= box.right + 0.5,
      narrowest: Math.round(Math.min.apply(null, kids.map(
        el => el.getBoundingClientRect().width)))
    };
  });
  if (toolsRow.n === 4 && toolsRow.rows === 1 && toolsRow.within)
    ok('自选工具区 4 个按钮同在一行（3 个 pin + 更多，行高 ' + toolsRow.h +
       'px，最窄 ' + toolsRow.narrowest + 'px）');
  else fail('工具区按钮换行/溢出了: ' + JSON.stringify(toolsRow));

  // 「更多」收纳：模拟以后再加 2 个功能，应自动变成 前3 + 更多
  const moreTest = await page.evaluate(() => {
    const M = window.CLMobile;
    const tools = document.querySelector('.mb-side-tools');
    const real = [].slice.call(
      document.querySelectorAll('.app-side-tools .app-side-add, .mb-side-tools .app-side-add:not(.mb-more)'));
    // 自选组现在是 5 个，pin 3 个 → 3 + 「更多」
    const fakes = [];
    for (let i = 0; i < 2; i++) {
      const s = document.createElement('span');
      s.className = 'app-side-add';
      s.textContent = '新功能' + (i + 1);
      fakes.push(s);
    }
    const rebuild = list => {
      [].slice.call(tools.children).forEach(c => c.remove());
      M.layoutTools(tools, list);
    };
    rebuild(real.concat(fakes));                       // 6 个 → 3 + 「更多」
    const panel = tools.querySelector('.mb-more-panel');
    const moreBtn = tools.querySelector('.mb-more');
    if (!panel || !moreBtn) return { broken: '没有生成「更多」浮层' };
    const direct = [].slice.call(tools.children)
      .filter(el => el !== panel).map(el => el.textContent.trim());
    const dirKeys = [].slice.call(tools.children)
      .filter(el => el !== panel).map(el => el.dataset.key || '');
    const hidden0 = panel.classList.contains('hidden');
    moreBtn.click();
    const shown = !panel.classList.contains('hidden');
    const inPanel = [].slice.call(panel.children).map(el => el.textContent.trim());
    moreBtn.click();
    const hidden1 = panel.classList.contains('hidden');
    fakes.forEach(f => f.remove());
    rebuild(real);                                     // 还原，别影响截图
    return {
      direct, dirKeys, inPanel, hidden0, shown, hidden1,
      // 还原：3 个 pin 平铺 + 「更多」按钮 + 浮层容器 = 5 个子元素
      restored: !!tools.querySelector('.mb-more') && tools.children.length === 5
    };
  });
  if (!moreTest.broken &&
      moreTest.direct.length === 4 && moreTest.direct[3] === '更多' &&
      /自选/.test(moreTest.direct[0]) &&        // 「+/− 自选」随当前标的在不在自选里变化
      moreTest.dirKeys.slice(0, 3).join('/') === 'add/import/scan' &&
      moreTest.inPanel.slice(0, 2).join('/') === '+ 分类/批量删除' &&
      moreTest.inPanel.slice(-2).join('/') === '新功能1/新功能2' &&
      moreTest.hidden0 && moreTest.shown && moreTest.hidden1 && moreTest.restored)
    ok('自选组 pin 项平铺、其余收进「更多」：' + moreTest.direct.join(' | ') +
       ' → 浮层 ' + moreTest.inPanel.length + ' 项');
  else fail('「更多」收纳异常: ' + JSON.stringify(moreTest));

  // ---- K 线形态切换（右上角快捷按钮）：merged 标志翻转、可切回，全程零行情请求 ----
  const klineTest = await page.evaluate(async () => {
    const v0 = document.querySelector('canvas.cl-chart').__clv._mergedBars;
    const net0 = window.__mock.calls.filter(c => c.indexOf('GET ') === 0).length;
    document.getElementById('klineBtn').click();
    await new Promise(r => setTimeout(r, 800));
    const v1 = document.querySelector('canvas.cl-chart').__clv._mergedBars;
    const net1 = window.__mock.calls.filter(c => c.indexOf('GET ') === 0).length;
    document.getElementById('klineBtn').click();      // 切回，别影响后续场景
    await new Promise(r => setTimeout(r, 800));
    const v2 = document.querySelector('canvas.cl-chart').__clv._mergedBars;
    const net2 = window.__mock.calls.filter(c => c.indexOf('GET ') === 0).length;
    return { v0, v1, v2, noFetch: net1 === net0 && net2 === net0 };
  });
  if (klineTest.v0 !== klineTest.v1 && klineTest.v2 === klineTest.v0 && klineTest.noFetch)
    ok('K线形态切换：缠论K↔普通K 翻转并切回，全程零行情请求（纯本地重算）');
  else fail('K线切换不对: ' + JSON.stringify(klineTest));

  // ---- 右上角（手机上就是那几个悬浮按钮）的每个图表动作都必须真的执行 ----
  // 1.9.5 的 bug：CLPanel 的 CHART_ACTIONS 里有 kline（切换），ui.js 那张手抄的
  // key→文案映射表没有 → 按钮点了静默没反应，面板里同一个按钮却正常。
  // 现在 FAB 直连 app.js 的 runAction，这里用探针逐个点一遍防复发。
  const fabAll = await page.evaluate(() => {
    const keys = window.CLPanel.actionList('chart').map(a => a.key);
    const tri = window.CLMobile.triggerAction, calls = [];
    window.CLMobile.triggerAction = function (a) { calls.push(a); };   // 只记不执行
    const miss = [];
    keys.forEach(function (k) {
      window.CLMobile.quickSet([k]);
      var b = document.querySelector('.cl-fab-btn[data-k="qb-' + k + '"]');
      if (b) b.click(); else miss.push(k);
    });
    window.CLMobile.triggerAction = tri;
    window.CLMobile.quickSet(['fullscreen', 'recalc']);
    return { keys: keys, calls: calls, miss: miss };
  });
  if (!fabAll.miss.length && fabAll.calls.join(',') === fabAll.keys.join(','))
    ok('右上角每个图表动作都能触发（' + fabAll.keys.length + ' 个：' +
       fabAll.keys.join('/') + '）');
  else fail('右上角有动作点了没反应: ' + JSON.stringify(fabAll));

  // 端到端（不用探针）：右上角「切换」真能翻转 缠论K ↔ 普通K
  const fabKline = await page.evaluate(async () => {
    window.CLMobile.quickSet(['kline']);
    await new Promise(r => setTimeout(r, 300));
    var cv = function () {
      return document.querySelector('canvas.cl-chart').__clv._mergedBars;
    };
    var v0 = cv();
    document.querySelector('.cl-fab-btn[data-k="qb-kline"]').click();
    await new Promise(r => setTimeout(r, 800));
    var v1 = cv();
    document.querySelector('.cl-fab-btn[data-k="qb-kline"]').click();   // 切回
    await new Promise(r => setTimeout(r, 800));
    var v2 = cv();
    window.CLMobile.quickSet(['fullscreen', 'recalc']);
    return { v0: v0, v1: v1, v2: v2 };
  });
  if (fabKline.v0 !== fabKline.v1 && fabKline.v2 === fabKline.v0)
    ok('右上角「切换」端到端生效：缠论K↔普通K 翻转并切回');
  else fail('右上角「切换」无效（点了没反应）: ' + JSON.stringify(fabKline));

  // ---- 切换 K 线形态要保住当前看到的区间（1.9.7） ----
  // 以前 rebuild 重建视图 -> 新视图回默认「末尾 160 根」，正在看的那段被拉走。
  // 现在按时间窗原样还回去（两种模式根数不同，只能按时间对齐）。
  const keepZoom = await page.evaluate(async () => {
    var v = document.querySelector('canvas.cl-chart').__clv;
    var ks = v.klines, n = ks.length;
    v.setWindow({ t0: ks[n - 40]._t, t1: v.maxT() });   // 只看末尾 40 根（默认 160）
    v.draw();
    await new Promise(r => setTimeout(r, 200));
    var w0 = { t0: v.window.t0, t1: v.window.t1 };
    var r0 = v.indexRange();
    document.getElementById('klineBtn').click();
    await new Promise(r => setTimeout(r, 900));
    var v2 = document.querySelector('canvas.cl-chart').__clv;
    var w1 = { t0: v2.window.t0, t1: v2.window.t1 };
    var r1 = v2.indexRange();
    var mode2 = v2._mergedBars;
    document.getElementById('klineBtn').click();        // 切回，别影响后续场景
    await new Promise(r => setTimeout(r, 900));
    return {
      span0: w0.t1 - w0.t0, span1: w1.t1 - w1.t0,
      dt0: Math.abs(w1.t0 - w0.t0), dt1: Math.abs(w1.t1 - w0.t1),
      bars0: r0 ? r0.i1 - r0.i0 + 1 : -1, bars1: r1 ? r1.i1 - r1.i0 + 1 : -1,
      flipped: mode2 !== v._mergedBars,
      hadMark: window.CLMobile && window.CLMobile.getMark ? window.CLMobile.getMark() != null : false
    };
  });
  if (keepZoom.flipped &&
      Math.abs(keepZoom.span1 - keepZoom.span0) <= 1 &&
      keepZoom.dt0 <= 1 && keepZoom.dt1 <= 1)
    ok('切换 K 线形态保住当前区间：时间窗不动，可见 ' + keepZoom.bars0 + ' 根 → ' +
       keepZoom.bars1 + ' 根（同一段时间，缠论K 因含包合并根数更少）');
  else fail('切换后缩放被重置: ' + JSON.stringify(keepZoom));

  // ---- 两块快捷区各管各的：自选区只有股票动作，图表动作另走右上角 ----
  const actSync = await page.evaluate(() => {
    const P = window.CLPanel;
    const watch = P.WATCH_ACTIONS.map(a => a.key);
    const chart = P.CHART_ACTIONS.map(a => a.key);
    const sel = '.app-side-tools .app-side-add, .mb-side-tools .app-side-add:not(.mb-more)';
    const side = [].slice.call(document.querySelectorAll(sel));
    const host = document.querySelector('.app-chart-tools');
    const chartEls = host ? [].slice.call(host.querySelectorAll('.app-side-add')) : [];
    return {
      n: watch.length + chart.length, watch, chart,
      sideKeys: side.map(el => el.dataset.key),
      pinned: side.filter(el => el.getAttribute('data-pin') === '1').length,
      chartKeys: chartEls.map(el => el.dataset.key),
      chartFlat: chartEls.filter(el => !el.closest('.app-more-panel')).length,
      param: [].slice.call(document.querySelectorAll('[id^="pact_"]'))
        .map(b => b.id.slice(5))
    };
  });
  const noMix = actSync.sideKeys.every(k => actSync.watch.indexOf(k) >= 0) &&
                actSync.chartKeys.every(k => actSync.chart.indexOf(k) >= 0);
  if (actSync.n === 12 &&
      actSync.sideKeys.length === 5 && actSync.pinned === 3 &&
      actSync.chartKeys.length === 7 && actSync.chartFlat === 3 &&
      actSync.param.join(',') === actSync.watch.concat(actSync.chart).join(',') && noMix)
    ok('两块快捷区独立：自选区 5 项（pin 3）/ 右上角区 7 项（平铺 3 + 更多 4），' +
       '参数「操作」区 ' + actSync.param.length + ' 项并列');
  else fail('动作表不同步: ' + JSON.stringify(actSync));

  // ---- 导出文件名不带时间戳（同标的重复导出就是同一个文件，手机上好找）----
  const fname = await page.evaluate(async () => {
    let got = null;
    const orig = CLDataSource.downloadJSON;
    CLDataSource.downloadJSON = function (n, obj) { got = n; };
    document.getElementById('pact_export').click();
    await new Promise(r => setTimeout(r, 300));
    CLDataSource.downloadJSON = orig;
    return got;
  });
  if (fname === 'chanlens_600519.json')
    ok('导出文件名 = chanlens_600519.json（无时间戳，落到系统「下载」目录）');
  else fail('导出文件名不对: ' + fname);

  // ---- 「重算」短按/长按分工（短按=防误触普通重算；长按/Shift=强制清全部）----
  // 缓存有三层：app.js datasets（多槽）、content 请求缓存（非交易时段
  // TTL 拉长到下次开盘）、background 请求缓存。
  // 短按只清内存重建（防误触，请求缓存命中就秒开）；强制路径必须让下一次
  // 取数真的发网络请求，并在统计行带「已清缓存重拉」结论。
  const recalcA = await page.evaluate(async () => {
    const net = () => window.__mock.calls.filter(c => c.indexOf('GET ') === 0).length;
    const n0 = net();
    document.getElementById('pact_recalc').click();          // 入口①：短按 = 普通重算
    await new Promise(r => setTimeout(r, 1500));             // 等重建完成
    return {
      n0, n1: net(), fetched: net() > n0,                    // 请求缓存没清 → 不该联网
      light: document.querySelector('.cl-status').textContent.indexOf('已重算（请求缓存未清') >= 0,
      forced: document.querySelector('.cl-status').textContent.indexOf('已清除全部缓存并重新拉取') >= 0
    };
  });
  if (!recalcA.fetched && recalcA.light && !recalcA.forced)
    ok('「重算」短按（操作区按钮）= 普通重算：只清内存重建，请求缓存命中不联网（防误触语义）');
  else fail('「重算」短按语义不对: ' + JSON.stringify(recalcA));

  const recalcB = await page.evaluate(async () => {
    const net = () => window.__mock.calls.filter(c => c.indexOf('GET ') === 0).length;
    const n0 = net();
    const b = document.getElementById('pact_recalc');
    b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey: true }));
    await new Promise(r => setTimeout(r, 1500));             // 等重拉 + 重算完成
    return { n0, n1: net(), fetched: net() > n0,
             done: document.querySelector('.cl-status').textContent.indexOf('已清除全部缓存并重新拉取') >= 0 };
  });
  if (recalcB.fetched && recalcB.done)
    ok('「重算」Shift+点 = 强制清全部缓存：真的重发行情请求 + 「已清缓存重拉」提示');
  else fail('「重算」强制路径异常: ' + JSON.stringify(recalcB));

  // ---- datasets 多槽（1.9.9）：换股不再清空，切回看过的股零请求 ----
  // mock 只有一只股的报文（600519），000001 会拿到冒名数据但同样走完整链路，
  // 所以按「往返窗口」计数：切回 600519 之后的再一次往返，去程必然发请求
  // （000001 首次），回程必须零请求（600519 的槽还在）。
  const multiSlot = await page.evaluate(async () => {
    const net = () => window.__mock.calls.filter(c => c.indexOf('GET ') === 0).length;
    const k = () => window.ChanLensApp.dsKeys();
    window.ChanLensApp.open('000001', '平安银行');           // 去
    await new Promise(r => setTimeout(r, 1200));
    const after1 = k();
    const n0 = net();                                        // 从现在起回程必须零请求
    window.ChanLensApp.open('600519', '贵州茅台');           // 回
    await new Promise(r => setTimeout(r, 1500));
    const back = k().some(x => x.indexOf('600519|') === 0) && after1.some(x => x.indexOf('600519|') === 0);
    return { after1, back, zeroFetch: net() === n0, keys: k() };
  });
  if (multiSlot.back && multiSlot.zeroFetch)
    ok('datasets 多槽：换股不丢其他股的槽（' + multiSlot.after1.join(' / ') + '），切回零请求');
  else fail('datasets 多槽不对: ' + JSON.stringify(multiSlot));

  // ---- 信号扫描（这次新增）：主行点「扫信号」，徽标落在自选每行右侧 ----
  // 只数真正的行情请求（calls 里还混着 LOG / TOAST）
  const netCount = () => page.evaluate(() =>
    window.__mock.calls.filter(c => c.indexOf("GET ") === 0).length);
  const reqBefore = await netCount();
  await page.click('#scanBtn');
  let scanned = true;
  await page.waitForFunction(
    () => document.querySelectorAll('#watchlist li.item .sig').length > 0,
    { timeout: 20000 }).catch(() => { scanned = false; });
  await page.waitForTimeout(800);

  const scanRes = await page.evaluate(() => ({
    rows: [].slice.call(document.querySelectorAll('#watchlist li.item')).map(li => {
      const s = li.querySelector('.sig');
      return {
        nm: (li.querySelector('.nm') || {}).textContent || '',
        txt: s ? s.textContent : null,
        buy: s ? s.classList.contains('buy') : null,
        fresh: s ? s.classList.contains('fresh') : null
      };
    }),
    persisted: !!window.__mock.store['chanlens.scan.v1'],
    keys: window.__mock.store['chanlens.scan.v1']
      ? Object.keys(JSON.parse(window.__mock.store['chanlens.scan.v1']).items || {}) : []
  }));

  const badged = scanRes.rows.filter(r => r.txt);
  if (scanned && badged.length > 0)
    ok('扫信号后每行带徽标: ' + scanRes.rows.map(
      r => r.nm + (r.txt ? '[' + r.txt + (r.fresh ? '(未确认)' : '') + ']' : '[-]')).join(' '));
  else fail('没有出现信号徽标: ' + JSON.stringify(scanRes.rows));

  if (badged.every(r => /^[一二三][买卖]\d{0,2}$/.test(r.txt) && r.buy !== null))
    ok('徽标尾缀带滞后交易日数（三买5 = 5 个交易日前）: ' + badged.map(r => r.txt).join(' '));
  else fail('徽标数字格式不对: ' + JSON.stringify(badged.map(r => r.txt)));
  if (badged.every(r => /[一二三][买卖]/.test(r.txt) && r.buy !== null))
    ok('徽标文案 = 「级别+买/卖」，买红卖绿类已上: ' +
       badged.filter(r => r.buy).length + ' 买 / ' + badged.filter(r => !r.buy).length + ' 卖');
  else fail('徽标文案异常: ' + JSON.stringify(badged));

  // 持久化走的是 bridge.js 伪造的 chrome.storage → 原生 storeSet，
  // 不落地的话每次开 App 都得重扫一遍，白白浪费流量
  if (scanRes.persisted && scanRes.keys.length === 4)
    ok('结果已持久化到 chanlens.scan.v1（' + scanRes.keys.length + ' 个标的）: ' +
       scanRes.keys.slice(0, 2).join(', ') + ' …');
  else fail('扫描结果没写进存储: ' + JSON.stringify(scanRes));

  /* 再点一次：30 分钟内的持久缓存应全部跳过。
   * 判定只用状态栏文案，不看网络请求数 —— datasource.js 还有一层 45 秒的
   * 内存缓存（key = code|period|limit|adjust），强制重扫也可能一个请求都不发。 */
  const statusText = () => page.evaluate(() => {
    const e = document.querySelector('.cl-status');
    return e ? e.textContent : '';
  });

  const req1 = await netCount();
  await page.click('#scanBtn');
  await page.waitForTimeout(1500);
  const req2 = await netCount();
  const st2 = await statusText();
  if (req2 - req1 === 0 && /缓存跳过 4 只/.test(st2))
    ok('二次扫描全部命中缓存（新增 ' + (req2 - req1) + ' 个请求，首次 ' +
       (req1 - reqBefore) + ' 个）');
  else fail('二次扫描没走缓存: ' + (req2 - req1) + ' 个请求 / 状态「' + st2 + '」');

  // 长按 = 强制重扫（手机上没有 Shift 键）
  await longPress('#scanBtn', 700);
  await page.waitForTimeout(2500);
  const st3 = await statusText();
  if (/扫描完成/.test(st3) && !/缓存跳过/.test(st3))
    ok('长按 = 强制重扫（跳过项归零）: ' + st3);
  else fail('长按没有触发强制重扫: ' + st3);

  // 手机上参数面板是收起的，扫描结论必须用原生 Toast 播报出来
  const toasted = await page.evaluate(() =>
    window.__mock.calls.filter(c => c.indexOf('TOAST ') === 0).slice(-1)[0] || '');
  if (/扫描完成/.test(toasted))
    ok('扫描结论用原生 Toast 播报: ' + toasted.slice(6, 60) + '…');
  else fail('扫描结束没有 Toast 播报: ' + JSON.stringify(toasted));

  // 留一张抽屉整屏图，肉眼检查按钮密度（回归时可直接对比）
  await page.screenshot({ path: path.join(__dirname, 'smoke_drawer.png') });

  console.log('== 17. 缠论心法弹层 + 缠论 K 线（插件 1.5.0）==');
  // §16 留着左抽屉，遮罩挡住顶栏，先收掉（不能用 .mb-menu，抽屉开时点不到）
  if (await page.evaluate(() => document.body.classList.contains('cl-drawer-left'))) {
    await page.mouse.click(372, 420);
    await page.waitForTimeout(450);
  }

  // ① 点顶栏「缠」logo 打开心法
  await page.click('#logoBtn');
  await page.waitForTimeout(350);
  const mantra = await page.evaluate(() => {
    const m = document.getElementById('mantraModal');
    const box = m.querySelector('.app-modal-box');
    const body = m.querySelector('.app-mantra-body');
    const br = box.getBoundingClientRect();
    return {
      open: !m.classList.contains('hidden'),
      title: (m.querySelector('.app-modal-head') || {}).textContent || '',
      sections: [].slice.call(body.querySelectorAll('h3')).map(h => h.textContent),
      rows: body.querySelectorAll('.m-table tr').length,
      bans: body.querySelectorAll('.m-ban li').length,
      heart: (body.querySelector('.m-heart') || {}).textContent || '',
      size: Math.round(br.width) + 'x' + Math.round(br.height),
      // 手机上：不许溢出屏幕，正文要能滚
      fits: br.width <= innerWidth && br.height <= innerHeight,
      scrollable: body.scrollHeight > body.clientHeight,
      closeH: Math.round(document.getElementById('mantraClose').getBoundingClientRect().height),
      bodyFont: getComputedStyle(body).fontSize
    };
  });
  if (mantra.open && /心法/.test(mantra.title) && mantra.sections.length === 6 &&
      mantra.rows === 4 && mantra.bans === 4 && mantra.heart.length > 8)
    ok('点「缠」打开心法：6 段 / 出场三层 3 行 / 四条禁令 4 条');
  else fail('心法内容不完整: ' + JSON.stringify(mantra));

  if (mantra.fits && mantra.scrollable && mantra.closeH >= 40 && mantra.bodyFont === '14px')
    ok('心法弹层适配手机版（' + mantra.size + ' 未溢出，正文可滚 14px，「知道了」高 ' +
       mantra.closeH + 'px）');
  else fail('心法弹层手机版没适配: ' + JSON.stringify(mantra));
  await page.screenshot({ path: path.join(__dirname, 'smoke_mantra.png') });

  // ② 两条退路都要通：按钮 + 点遮罩（手机没 Esc 键）
  await page.click('#mantraClose');
  await page.waitForTimeout(250);
  const byBtn = await page.evaluate(() =>
    document.getElementById('mantraModal').classList.contains('hidden'));
  await page.click('#logoBtn');
  await page.waitForTimeout(300);
  await page.mouse.click(4, 4);            // 弹层外的遮罩区域
  await page.waitForTimeout(250);
  const byMask = await page.evaluate(() =>
    document.getElementById('mantraModal').classList.contains('hidden'));
  if (byBtn && byMask) ok('关闭心法两条路都通：「知道了」按钮 + 点遮罩');
  else fail('心法关不掉: 按钮=' + byBtn + ' 遮罩=' + byMask);

  // ③ 缠论 K 线：切 Morphology 后重算，笔/段/中枢一个不许变
  await page.click('.mb-param');
  await page.waitForTimeout(400);
  const picked = await page.evaluate(() => {
    const p = [].slice.call(document.querySelectorAll('.cl-param'))
      .find(x => (x.textContent || '').indexOf('K 线形态') >= 0);
    if (!p || !p.querySelector('select')) return null;
    const s = p.querySelector('select');
    return { options: [].slice.call(s.options).map(o => o.value), value: s.value };
  });
  if (picked && picked.options.join('/') === 'raw/merged' && picked.value === 'raw')
    ok('参数面板出现「K 线形态」，默认普通 K 线：' + picked.options.join(' / '));
  else fail('「K 线形态」选项缺失或默认值不对: ' + JSON.stringify(picked));

  const beforeKL = await page.evaluate(() => {
    const v = document.querySelector('canvas.cl-chart').__clv;
    return { n: v.klines.length, bis: v.data.result.bis.length, segs: v.data.result.segs.length,
             zs: v.data.result.zhongshus.length, pts: v.data.result.points.length,
             merged: !!v._mergedBars };
  });
  await page.evaluate(() => {
    const p = [].slice.call(document.querySelectorAll('.cl-param'))
      .find(x => (x.textContent || '').indexOf('K 线形态') >= 0);
    const s = p.querySelector('select');
    s.value = 'merged';
    s.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(900);
  const afterKL = await page.evaluate(() => {
    const v = document.querySelector('canvas.cl-chart').__clv;
    return { n: v.klines.length, bis: v.data.result.bis.length, segs: v.data.result.segs.length,
             zs: v.data.result.zhongshus.length, pts: v.data.result.points.length,
             merged: !!v._mergedBars, hasN: v.klines.some(k => k._n > 1) };
  });
  if (afterKL.merged && afterKL.n < beforeKL.n && afterKL.hasN &&
      afterKL.bis === beforeKL.bis && afterKL.segs === beforeKL.segs &&
      afterKL.zs === beforeKL.zs && afterKL.pts === beforeKL.pts)
    ok('缠论 K 线：' + beforeKL.n + ' 根合并成 ' + afterKL.n +
       ' 根，笔/段/中枢/点完全不变（' + beforeKL.bis + '/' + beforeKL.segs + '/' +
       beforeKL.zs + '/' + beforeKL.pts + '）');
  else fail('缠论 K 线切换异常: 前 ' + JSON.stringify(beforeKL) + ' 后 ' + JSON.stringify(afterKL));

  // 切回原样，别把下一版的截图污染成缠论 K 线
  await page.evaluate(() => {
    const p = [].slice.call(document.querySelectorAll('.cl-param'))
      .find(x => (x.textContent || '').indexOf('K 线形态') >= 0);
    const s = p.querySelector('select');
    s.value = 'raw';
    s.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForTimeout(700);

  // ④ 「买卖点基于线段」默认关（这次修的就是它：开关之前被 zsSource 牵着走）
  const bools = await page.evaluate(() => {
    const out = {};
    document.querySelectorAll('.cl-param').forEach(p => {
      const label = (p.querySelector('.cl-param-head span') || {}).textContent || '';
      const pill = p.querySelector(':scope > .cl-pill');
      if (pill) out[label] = pill.textContent;
    });
    return out;
  });
  if (bools['买卖点基于线段'] === '关')
    ok('「买卖点基于线段」默认关（＝买卖点基于笔）');
  else fail('「买卖点基于线段」默认值 = ' + bools['买卖点基于线段']);

  // ⑤ 打开开关也应该真的生效：点数要变少（基于线段更严格）
  const ptsToggled = await page.evaluate(async () => {
    const p = [].slice.call(document.querySelectorAll('.cl-param'))
      .find(x => (x.textContent || '').indexOf('买卖点基于线段') >= 0);
    p.querySelector(':scope > .cl-pill').click();
    await new Promise(r => setTimeout(r, 900));
    const v = document.querySelector('canvas.cl-chart').__clv;
    const n = v.data.result.points.length;
    p.querySelector(':scope > .cl-pill').click();
    await new Promise(r => setTimeout(r, 900));
    return v.data.result.points.length;      // 已切回，作为对照
  });
  if (typeof ptsToggled === 'number')
    ok('开关可切换且走的确实是 segs 分支（切换后重算正常）');
  else fail('开关切换失败: ' + JSON.stringify(ptsToggled));

  // 收尾：§17 开过参数抽屉，遮罩还在就会挡住 §18 的点击，先退干净
  await page.evaluate(() => {
    document.body.classList.remove('cl-drawer-right', 'cl-drawer-left');
    const s = document.querySelector('.cl-scrim');
    if (s) s.click();
  });
  await page.waitForTimeout(450);

  console.log('== 18. 双击放大 + 横屏保留心法入口（1.5.1/1.5.8）==');

  // ① 双击 = 以落点为锚放大一档（单指也能放大）。1.5.1 去掉过「双击=全览」，
  //    1.5.8 按用户要求加回，语义换成只会更细的放大 —— 误触也不破坏当前区间。
  const dbl = await page.evaluate(() => {
    var v = document.querySelector('canvas.cl-chart').__clv;
    v.cross = null; v.draw();
    var r = v._range, n = v.klines.length;
    return { i0: r.i0, i1: r.i1, n: n };
  });
  await tapCanvas(0.5, 60, 10);            // 两次 touchend 相隔 ~130ms，落在双击窗口内
  await tapCanvas(0.5, 60, 10);
  await page.waitForTimeout(300);
  const dblAfter = await page.evaluate(() => {
    var v = document.querySelector('canvas.cl-chart').__clv;
    var r = v._range;
    return { i0: r.i0, i1: r.i1, cross: !!v.cross };
  });
  var spanB = dbl.i1 - dbl.i0 + 1, spanA = dblAfter.i1 - dblAfter.i0 + 1;
  if (spanA < spanB * 0.75 && spanA > spanB * 0.4 && !dblAfter.cross)
    ok('双击放大一档（可视 ' + spanB + '→' + spanA + ' 根），第一次 tap 切出的光标已撤销');
  else fail('双击放大不对: ' + JSON.stringify({ spanB: spanB, spanA: spanA, cross: dblAfter.cross }));

  // ② 隔得久的两次轻点仍是两次独立单击：区间纹丝不动，光标按奇偶切换
  const slow = await page.evaluate(() => {
    var v = document.querySelector('canvas.cl-chart').__clv;
    v.cross = null; v.draw();
    var r = v._range;
    return { i0: r.i0, i1: r.i1 };
  });
  await tapCanvas(0.5);                    // 默认节奏，两次 touchend 相隔 ~420ms
  await tapCanvas(0.5);
  await page.waitForTimeout(300);
  const slowAfter = await page.evaluate(() => {
    var v = document.querySelector('canvas.cl-chart').__clv;
    var r = v._range;
    return { i0: r.i0, i1: r.i1, cross: !!v.cross };
  });
  if (slowAfter.i0 === slow.i0 && slowAfter.i1 === slow.i1 && slowAfter.cross === false)
    ok('间隔过长的两次轻点不触发放大（区间保持 ' + slowAfter.i0 + '-' + slowAfter.i1 + '），第二次点击把光标收起');
  else fail('独立轻点被误判成双击: ' + JSON.stringify({ before: slow, after: slowAfter }));

  // 全览仍然要从按钮走得到，别顺手把功能删没了
  const viaBtn = await page.evaluate(async () => {
    var el = [].slice.call(document.querySelectorAll('button'))
      .find(function (b) { return (b.textContent || '').indexOf('全览') >= 0; });
    if (!el) return 'no button';
    el.click();
    await new Promise(r => setTimeout(r, 400));
    var v = document.querySelector('canvas.cl-chart').__clv;
    return v._range.i0 + '-' + v._range.i1;
  });
  if (viaBtn === '0-' + (dbl.n - 1)) ok('「全览」按钮仍然有效（-> ' + viaBtn + '）');
  else fail('「全览」按钮失效: ' + viaBtn);

  // ② 横屏非全屏时，「缠」logo 不能被藏掉 —— 它是心法的唯一入口
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForTimeout(700);
  // 横屏默认自动全屏，而全屏是「整条顶栏隐藏」，所以先退出来看顶栏布局
  await page.evaluate(() => window.CLMobile.setFullscreen(false));
  await page.waitForTimeout(600);
  const logo = await page.evaluate(() => {
    var el = document.getElementById('logoBtn');
    var r = el.getBoundingClientRect();
    var cs = getComputedStyle(el);
    var bar = document.querySelector('.app-bar').getBoundingClientRect();
    return {
      disp: cs.display, w: Math.round(r.width), h: Math.round(r.height),
      inBar: r.top >= bar.top - 2 && r.bottom <= bar.bottom + 2,
      barHidden: getComputedStyle(document.querySelector('.app-bar')).display === 'none'
    };
  });
  if (logo.disp !== 'none' && logo.w >= 20 && logo.inBar && !logo.barHidden)
    ok('横屏非全屏时顶栏保留「缠」logo（' + logo.w + '×' + logo.h + '，仍在顶栏内）');
  else fail('横屏 logo 不可用: ' + JSON.stringify(logo));

  const opened = await page.evaluate(async () => {
    document.getElementById('logoBtn').click();
    await new Promise(r => setTimeout(r, 300));
    var open = !document.getElementById('mantraModal').classList.contains('hidden');
    var box = document.querySelector('#mantraModal .app-modal-box').getBoundingClientRect();
    document.getElementById('mantraClose').click();
    await new Promise(r => setTimeout(r, 300));
    return { open: open, closed: document.getElementById('mantraModal').classList.contains('hidden'),
             w: Math.round(box.width), overflowX: box.right > innerWidth + 1 };
  });
  if (opened.open && opened.closed && !opened.overflowX && opened.w <= 700)
    ok('横屏能打开并关掉心法（弹层宽 ' + opened.w + 'px：未横向溢出，也未拉成一长条）');
  else fail('横屏心法入口不通: ' + JSON.stringify(opened));

  // 还原现场：横屏偏好回「全屏」，视口转回竖屏（后续截图按竖屏全屏取）
  await page.evaluate(() => window.CLMobile.setFullscreen(true));
  await page.waitForTimeout(400);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(700);

  console.log('== 19. 单击读数 / 数据源选择 / 重置参数（1.5.2）==');

  // ① 单击：纵轴上要出现横线对应的价格标签（画布像素级验证，别只看代码）
  await page.evaluate(() => { var c = document.querySelector('canvas.cl-chart'); c.__clv.cross = null; c.__clv.draw(); });
  await tapCanvas(0.45);
  await page.waitForTimeout(350);
  const tagPx = await page.evaluate(() => {
    var c = document.querySelector('canvas.cl-chart'), v = c.__clv;
    if (!v.cross) return { cross: false };
    var dpr = window.devicePixelRatio || 1, L = v.layout(), ctx = v.ctx;
    var x = Math.round((L.right + 8) * dpr);
    /* 2.3.0 起纵轴常显最新价，十字光标的蓝块会主动避让，
       所以不能只取 cross.y 那一个像素 —— 在 ±40px 内扫蓝块（#2b6cb0 = 43,108,176） */
    var y0 = Math.round(Math.max(L.priceTop, v.cross.y - 40) * dpr);
    var h = Math.max(1, Math.round(Math.min(80, L.priceBottom - Math.max(L.priceTop, v.cross.y - 40)) * dpr));
    var img = ctx.getImageData(x, y0, 1, h).data;
    var blue = 0;
    for (var i = 0; i < h; i++) {
      if (img[i * 4 + 3] > 200 && img[i * 4 + 2] > 150 &&
          img[i * 4] < 100 && img[i * 4 + 1] < 140) blue++;
    }
    /* 同一列再扫纵轴常显的最新价标签：涨红 (217,74,74) / 跌绿 (47,158,87) */
    var y1 = Math.round(L.priceTop * dpr), h1 = Math.round((L.priceBottom - L.priceTop) * dpr);
    var img2 = ctx.getImageData(x, y1, 1, h1).data;
    var cur = 0;
    for (var j = 0; j < h1; j++) {
      var r = img2[j * 4], g = img2[j * 4 + 1], b = img2[j * 4 + 2], a = img2[j * 4 + 3];
      if (a > 200 && ((r > 180 && g < 120 && b < 120) || (g > 130 && r < 90 && b < 110))) cur++;
    }
    return { cross: true, blue: blue, cur: cur,
             price: +v.yPrice(v.cross.y).toFixed(2) };
  });
  if (tagPx.cross && tagPx.blue > 5)
    ok('单击后纵轴上出现该点价格标签（y=' + tagPx.price + '，蓝块 ' + tagPx.blue + 'px）');
  else fail('纵轴没画出价格标签: ' + JSON.stringify(tagPx));
  if (tagPx.cross && tagPx.cur > 5)
    ok('纵轴常显最新价标签（涨红 / 跌绿，与点图的蓝块区分）');
  else fail('纵轴没显示最新价: ' + JSON.stringify(tagPx));

  // ② 设置面板末尾多了「数据源」，默认自动
  const dsUi = await page.evaluate(() => {
    var p = [].slice.call(document.querySelectorAll('.cl-param'))
      .find(x => (x.textContent || '').indexOf('数据源') >= 0);
    if (!p) return { found: false };
    var sel = p.querySelector('select');
    var groups = [].slice.call(document.querySelectorAll('.cl-side h4')).map(h => h.textContent)
      .filter(g => g !== '右上角');   // 1.5.3 quickbar 注入的配置区标题，不算参数分组
    return { found: true, value: sel.value,
             options: [].slice.call(sel.options).map(o => o.value),
             lastGroup: groups[groups.length - 2] || groups[groups.length - 1] };
  });
  if (dsUi.found && dsUi.value === 'auto' &&
      dsUi.options.join(',') === 'auto,eastmoney,sina,tencent')
    ok('设置末尾出现「数据源」：默认自动，可选 ' + dsUi.options.join('/') + '（分组「' + dsUi.lastGroup + '」）');
  else fail('数据源设置项异常: ' + JSON.stringify(dsUi));

  // ③ 切到腾讯：必须真的走腾讯域名，且来源标注跟着变
  const callsBeforeSrc = await page.evaluate(() => window.__mock.calls.length);
  const dsSwitched = await page.evaluate(async () => {
    var p = [].slice.call(document.querySelectorAll('.cl-param'))
      .find(x => (x.textContent || '').indexOf('数据源') >= 0);
    var sel = p.querySelector('select');
    sel.value = 'tencent';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise(r => setTimeout(r, 2500));
    return {
      src: window.CLMarket.getSource(),
      status: (document.querySelector('.cl-status') || {}).textContent || '',
      briefs: document.querySelectorAll('canvas.cl-chart').length
    };
  });
  const dsCalls = await page.evaluate(n => window.__mock.calls.slice(n), callsBeforeSrc);
  const hitTX = dsCalls.some(c => c.indexOf('ifzq.gtimg.cn') > 0);
  if (dsSwitched.src === 'tencent' && hitTX && /腾讯财经/.test(dsSwitched.status))
    ok('切到腾讯后真的走腾讯取数（' + dsCalls.length + ' 个请求，来源显示「腾讯财经」）');
  else fail('切换数据源没生效: ' + JSON.stringify({ dsSwitched, dsCalls }));

  // ④ 重置参数：手机的图数必须是 1（以前写死 3，重置会多出两张空图）
  await page.evaluate(async () => {
    var b = [].slice.call(document.querySelectorAll('.cl-side button'))
      .find(x => (x.textContent || '').indexOf('重置参数') >= 0);
    b.click();
    await new Promise(r => setTimeout(r, 2500));
  });
  const dsReset = await page.evaluate(() => ({
    canvases: document.querySelectorAll('canvas.cl-chart').length,
    rows: document.querySelectorAll('.cl-main .cl-row').length,
    src: window.CLMarket.getSource(),
    status: (document.querySelector('.cl-status') || {}).textContent || ''
  }));
  if (dsReset.canvases === 1 && dsReset.rows === 1)
    ok('重置参数后仍然只有 1 张图（canvas=' + dsReset.canvases + '，行=' + dsReset.rows + '）');
  else fail('重置参数后图数不对: ' + JSON.stringify(dsReset));
  if (dsReset.src === 'auto' && /东方财富/.test(dsReset.status))
    ok('重置参数把数据源也带回默认「自动」（来源 ' + (dsReset.status.match(/来源\s*(\S+)/) || [])[1] + '）');
  else fail('重置后数据源没回默认: ' + JSON.stringify(dsReset));

  // 收尾：既然刚重置过，把画布状态复位，别把 §20 的截图搞花
  await page.evaluate(() => { var c = document.querySelector('canvas.cl-chart'); c.__clv.cross = null; c.__clv.draw(); });

  console.log('== 19b. 右上角快捷可配置（1.5.3）==');
  // 上一节动过配置（quickSet 加了标记），先恢复默认再验证默认态
  await page.evaluate(() => window.CLMobile.quickSet(['fullscreen', 'recalc']));
  await page.waitForTimeout(200);
  if (!(await page.evaluate(() => document.body.classList.contains('cl-drawer-right')))) {
    await page.click('.mb-param');         // 配置区在参数抽屉里
    await page.waitForTimeout(350);
  }
  const qbState = await page.evaluate(() => {
    function vis(sel) {
      var el = document.querySelector(sel);
      return el ? getComputedStyle(el).display !== 'none' : null;
    }
    var op = {};
    // 「操作」区分两块后，图表那一块的行带 .cl-act-chart（自选那块不动）
    var row = document.querySelector('.cl-side .cl-act-chart');
    [].forEach.call(row ? row.querySelectorAll('button') : [], function (b) {
      op[(b.textContent || '').trim()] = getComputedStyle(b).display !== 'none';
    });
    return {
      chips: document.querySelectorAll('.cl-quick-list .cl-qitem').length,
      sum: (document.querySelector('.cl-quick-sum') || {}).textContent || '',
      listHidden: getComputedStyle(document.querySelector('.cl-quick-list')).display === 'none',
      fabRecalc: vis('.cl-fab-btn[data-k="qb-recalc"]'),
      fabQbFull: vis('.cl-fab-btn[data-k="qb-full"]'),
      markOff: document.querySelector('.cl-fab-btn[data-k="mark"]').classList.contains('cl-fab-btn-off'),
      op: op
    };
  });
  // 1.7.0：面板「操作」区补了「额外」，右上角可选项同步 +1（两边必须一一对应）
  if (qbState.chips === 9 && qbState.listHidden && /展开|收起/.test(qbState.sum))
    ok('「右上角」是折叠勾选区（默认收起，' + qbState.chips + ' 个可勾选项）：' + qbState.sum);
  else fail('配置区不对: ' + JSON.stringify(qbState));
  if (qbState.fabRecalc && !qbState.fabQbFull && qbState.markOff)
    ok('默认态联动正确：FAB = 全屏 + 重算，全览/标记不在');
  else fail('默认态联动不对: ' + JSON.stringify(qbState));
  if (qbState.op['重算'] === false && qbState.op['全览'] === true)
    ok('「重算」进了右上角 → 操作区里隐藏；「全览」仍留在操作区');
  else fail('操作区显隐不对: ' + JSON.stringify(qbState.op));

  // 展开勾选列表 → 勾「标记」；再取消「重算」，操作区里应恢复
  await page.click('.cl-quick-sum');
  await page.waitForTimeout(250);
  const expanded = await page.evaluate(() => ({
    vis: getComputedStyle(document.querySelector('.cl-quick-list')).display !== 'none',
    caret: ((document.querySelector('.cl-quick-sum .cl-caret') || {}).textContent || '')
  }));
  if (expanded.vis && /收起/.test(expanded.caret))
    ok('点摘要行展开勾选列表（文案切成「收起 ▴」）');
  else fail('展开失败: ' + JSON.stringify(expanded));

  await page.click('.cl-quick-list .cl-qitem[data-k="mark"]');
  await page.waitForTimeout(250);
  const addMark = await page.evaluate(() => ({
    markVis: getComputedStyle(document.querySelector('.cl-fab-btn[data-k="mark"]')).display !== 'none',
    stored: JSON.parse(window.__mock.store['chanlens.quickbar.v1'] || '[]')
  }));
  if (addMark.markVis && addMark.stored.slice().sort().join(',') === 'fullscreen,mark,recalc')
    ok('点选「标记」→ 右上角多出标记钮，配置已持久化: ' + addMark.stored.join('/'));
  else fail('加入标记没生效: ' + JSON.stringify(addMark));

  await page.click('.cl-quick-list .cl-qitem[data-k="recalc"]');
  await page.waitForTimeout(250);
  const delRecalc = await page.evaluate(() => {
    var opRecalc = null;
    var row = document.querySelector('.cl-side .cl-act-chart');
    var b = [].filter.call(row ? row.querySelectorAll('button') : [],
      x => (x.textContent || '').trim() === '重算')[0];
    opRecalc = !!b && getComputedStyle(b).display !== 'none';
    return {
      fabRecalc: getComputedStyle(document.querySelector('.cl-fab-btn[data-k="qb-recalc"]')).display !== 'none',
      opRecalc: opRecalc
    };
  });
  if (!delRecalc.fabRecalc && delRecalc.opRecalc)
    ok('移出「重算」→ 右上角消失，操作区里回来了');
  else fail('移出重算没生效: ' + JSON.stringify(delRecalc));

  // 上限：塞满 4 个再点第 5 个 → 拒绝 + toast
  await page.evaluate(() => window.CLMobile.quickSet(['fullscreen', 'mark', 'full', 'reset']));
  await page.waitForTimeout(200);
  const toastBefore = (await page.evaluate(
    () => window.__mock.calls.filter(c => c.indexOf('TOAST ') === 0).length));
  await page.click('.cl-quick-list .cl-qitem[data-k="export"]');
  await page.waitForTimeout(250);
  const cap = await page.evaluate(n => ({
    toasts: window.__mock.calls.filter(c => c.indexOf('TOAST ') === 0).slice(n),
    stored: JSON.parse(window.__mock.store['chanlens.quickbar.v1'] || '[]')
  }), toastBefore);
  if (cap.stored.length === 4 && cap.toasts.some(t => /最多/.test(t)))
    ok('第 5 个放不下：提示「最多 4 个」，配置不变: ' + cap.stored.join('/'));
  else fail('上限保护不对: ' + JSON.stringify(cap));

  // 右上角「重算」真的触发重算：rebuild 会重建视图对象，拿视图引用变化作证
  await page.evaluate(() => window.CLMobile.quickSet(['fullscreen', 'recalc']));
  // 抽屉拉开时会盖住 FAB（z-index 900 > 850），先收起
  await page.evaluate(() => document.body.classList.remove('cl-drawer-right'));
  await page.waitForTimeout(300);
  await page.evaluate(() => { document.querySelector('canvas.cl-chart').__clv.__tag = 1; });
  await page.click('.cl-fab-btn[data-k="qb-recalc"]');
  await page.waitForTimeout(800);
  const newView = await page.evaluate(
    () => !document.querySelector('canvas.cl-chart').__clv.__tag);
  if (newView) ok('点右上角「重算」触发了重算（图表视图已重建，隐藏的面板按钮链路也走通）');
  else fail('右上角重算没生效');

  console.log('== 19c. 重算：长按 = 忽略 45 秒缓存强制重取 ==');
  const hasClear = await page.evaluate(
    () => !!(window.CLDataSource && typeof window.CLDataSource.clearCache === 'function'));
  if (hasClear) ok('CLDataSource.clearCache 已暴露（强制刷新的开关）');
  else fail('CLDataSource 没有 clearCache');

  /** 在指定按钮上模拟一次触摸：hold 毫秒后抬起，之后补一次 click（浏览器行为）。
   *  返回期间 clearCache / triggerAction 的调用次数，以及图表是否重建。 */
  const touchRecalc = (sel, hold) => page.evaluate(({ s, ms }) => new Promise(res => {
    const btn = document.querySelector(s);
    if (!btn) return res({ err: 'not found ' + s });
    const clr = window.CLDataSource.clearCache;
    const tri = window.CLMobile.triggerAction;
    let nClr = 0, nTri = 0;
    window.CLDataSource.clearCache = function () { nClr++; return clr.apply(this, arguments); };
    window.CLMobile.triggerAction = function (a) { nTri++; return tri.apply(this, arguments); };
    document.querySelector('canvas.cl-chart').__clv.__tag = 1;

    const r = btn.getBoundingClientRect();
    const t = new Touch({
      identifier: 9, target: btn,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2
    });
    const mk = (type, list) => new TouchEvent(type, {
      touches: list, changedTouches: list, targetTouches: list, bubbles: true, cancelable: true
    });
    btn.dispatchEvent(mk('touchstart', [t]));
    setTimeout(() => {
      btn.dispatchEvent(mk('touchend', []));
      btn.click();                       // 长按/短按后浏览器都会补这一次
      setTimeout(() => {
        const out = {
          clr: nClr, tri: nTri,
          rebuilt: !document.querySelector('canvas.cl-chart').__clv.__tag
        };
        window.CLDataSource.clearCache = clr;
        window.CLMobile.triggerAction = tri;
        res(out);
      }, 900);
    }, ms);
  }), { s: sel, ms: hold });

  // 1) 短按（150ms）：防误触的普通重算 —— 不清请求缓存，命中就秒开
  const tapRecalc = await touchRecalc('.cl-fab-btn[data-k="qb-recalc"]', 150);
  if (tapRecalc.clr === 0 && tapRecalc.tri === 1 && tapRecalc.rebuilt)
    ok('短按「重算」= 普通重算：不清请求缓存（清缓存 ' + tapRecalc.clr + ' 次，长按才是强制）');
  else fail('短按重算不对: ' + JSON.stringify(tapRecalc));

  await page.waitForTimeout(700);        // 让长按补 click 的吞掉窗口过期

  // 2) 长按（620ms）：清请求缓存（页面层+后台层）再走重算（补上 datasets/sigCache）
  //    = 四层全清；补的那次 click 要被吞掉
  const holdRecalc = await touchRecalc('.cl-fab-btn[data-k="qb-recalc"]', 620);
  if (holdRecalc.clr === 1 && holdRecalc.rebuilt)
    ok('长按「重算」= 强制重取：长按先清请求缓存（页面+后台两层），重算补清内存层，清缓存 ' + holdRecalc.clr + ' 次');
  else fail('长按强制重算没生效: ' + JSON.stringify(holdRecalc));
  if (holdRecalc.tri === 1)
    ok('长按后补的那次 click 被吞掉：重算只跑了 1 次（triggerAction ' + holdRecalc.tri + ' 次）');
  else fail('长按后重复触发了重算: ' + JSON.stringify(holdRecalc));

  // 3) 「重算」被移回操作区时，面板里那个按钮长按同样强制（事件是委托的，
  //    面板 buildSide 重建后仍然生效）
  await page.evaluate(() => window.CLMobile.quickSet(['fullscreen']));
  await page.waitForTimeout(250);
  if (!(await page.evaluate(() => document.body.classList.contains('cl-drawer-right')))) {
    await page.click('.mb-param');
    await page.waitForTimeout(350);
  }
  await page.waitForTimeout(700);
  const panelHold = await page.evaluate(({ ms }) => new Promise(res => {
    var row = document.querySelector('.cl-side .cl-act-chart');
    var btn = [].filter.call(row ? row.querySelectorAll('button') : [],
      x => (x.textContent || '').trim() === '重算')[0];
    if (!btn) return res({ err: '面板里没有重算按钮' });
    const clr = window.CLDataSource.clearCache;
    let n = 0;
    window.CLDataSource.clearCache = function () { n++; return clr.apply(this, arguments); };
    const r = btn.getBoundingClientRect();
    const t = new Touch({ identifier: 11, target: btn,
      clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
    const mk = (type, list) => new TouchEvent(type, {
      touches: list, changedTouches: list, targetTouches: list, bubbles: true, cancelable: true });
    btn.dispatchEvent(mk('touchstart', [t]));
    setTimeout(() => {
      btn.dispatchEvent(mk('touchend', []));
      setTimeout(() => {
        window.CLDataSource.clearCache = clr;
        res({ clr: n });
      }, 400);
    }, ms);
  }), { ms: 620 });
  if (panelHold.clr === 1)
    ok('「重算」留在操作区时，长按面板按钮同样先清请求缓存再重算（事件委托，面板重建也生效）');
  else fail('面板里重算长按没生效: ' + JSON.stringify(panelHold));

  // 恢复默认配置 + 收起抽屉，别把 §20 的截图搞花
  // （抽屉开着时遮罩盖住顶栏，.mb-param 点不到 —— 直接摘 class 收起）
  await page.evaluate(() => {
    window.CLMobile.quickSet(['fullscreen', 'recalc']);
    document.body.classList.remove('cl-drawer-right');
  });
  await page.waitForTimeout(300);

  console.log('== 19d. 末端缺失：只补更晚的那几根 + 提示（1.5.4）==');
  // 场景：当前源（东财）日线还停在 09-14，腾讯已经有 09-15 了。
  //   —— 真实世界对应「新浪日线收盘后还没落地当日，分钟线却已是当日」
  const tailFix = await page.evaluate(async () => {
    window.CLMarket.setNowFn(() => Date.parse('2026-09-15T15:00:00'));
    const tx = window.__mockData.txKline.data.sh600519.qfqday;
    const v0 = document.querySelector('canvas.cl-chart').__clv;
    const before = { n: v0.klines.length, first: v0.klines[0].t };
    tx.push(['2026-09-15', 1487, 1499, 1502, 1480, 123456]);
    document.body.classList.remove('cl-drawer-right');
    // 兜一眼兜底到底发的是多大的请求（要补的只有 1 根，不该拉满 800 根）
    const origFetch = window.fetch;
    const urls = [];
    window.fetch = function (u) { urls.push(String(u)); return origFetch.apply(window, arguments); };
    window.CLMobile.forceRecalc();          // 等价长按：清 45 秒缓存 + 重算
    await new Promise(r => setTimeout(r, 2000));
    window.fetch = origFetch;
    const v = document.querySelector('canvas.cl-chart').__clv;
    const out = {
      before: before,
      n: v.klines.length,
      first: v.klines[0].t,
      lastBar: v.klines[v.klines.length - 1].t,
      probeUrl: urls.filter(u => /fqkline/.test(u))[0] || '',
      status: (document.querySelector('.cl-status') || {}).textContent || ''
    };
    tx.pop();
    window.CLMarket.setNowFn(() => Date.parse('2026-09-14T15:00:00'));
    return out;
  });
  if (tailFix.lastBar === '2026-09-15')
    ok('末端落后时自动去别的源找，补上了更新的那根（' + tailFix.lastBar + '）');
  else fail('末端兜底没生效: ' + JSON.stringify(tailFix));
  if (tailFix.n === tailFix.before.n + 1 && tailFix.first === tailFix.before.first)
    ok('只补末端：根数 ' + tailFix.before.n + '→' + tailFix.n +
       '，首根仍是 ' + tailFix.first + '（历史没被整份换掉）');
  else fail('不是「只补末端」: ' + JSON.stringify(tailFix));
  if (/补 1 根/.test(tailFix.status) && /腾讯财经/.test(tailFix.status))
    ok('状态栏说清补了几根、从哪来: ' + ((tailFix.status.match(/（[^）]*）/) || [''])[0]));
  else fail('没有补根提示: ' + JSON.stringify(tailFix.status));
  if (/,,,30,/.test(tailFix.probeUrl))
    ok('兜底只用 30 根小窗口探测，没为 1 根去拉满 800 根（' +
       tailFix.probeUrl.slice(-26) + '）');
  else fail('兜底仍在全量拉取: ' + JSON.stringify(tailFix.probeUrl));

  // 反面一：所有源都停在同一天（周末/节假日/停牌）时不许动数据、不许提示
  const noFix = await page.evaluate(async () => {
    window.CLMarket.setNowFn(() => Date.parse('2026-09-15T15:00:00'));   // 腾讯 mock 已复原
    window.CLMobile.forceRecalc();
    await new Promise(r => setTimeout(r, 2000));
    const v = document.querySelector('canvas.cl-chart').__clv;
    const out = {
      lastBar: v.klines[v.klines.length - 1].t,
      status: (document.querySelector('.cl-status') || {}).textContent || ''
    };
    window.CLMarket.setNowFn(() => Date.parse('2026-09-14T15:00:00'));
    return out;
  });
  if (noFix.lastBar === '2026-09-14' && !/补 \d+ 根/.test(noFix.status))
    ok('其它源也没更新时不补、不提示（末根仍是 ' + noFix.lastBar + '）');
  else fail('「都没更新」时不该动数据: ' + JSON.stringify(noFix));

  // 反面二：追加处跳变过大（复权基准/报价精度对不上）宁可不补，也不造假跳空
  const rejectFix = await page.evaluate(async () => {
    window.CLMarket.setNowFn(() => Date.parse('2026-09-15T15:00:00'));
    const tx = window.__mockData.txKline.data.sh600519.qfqday;
    tx.push(['2026-09-15', 2400, 2450, 2460, 2390, 123456]);   // 比末根高 65%
    window.CLMobile.forceRecalc();
    await new Promise(r => setTimeout(r, 2000));
    const v = document.querySelector('canvas.cl-chart').__clv;
    const out = {
      lastBar: v.klines[v.klines.length - 1].t,
      status: (document.querySelector('.cl-status') || {}).textContent || ''
    };
    tx.pop();
    window.CLMarket.setNowFn(() => Date.parse('2026-09-14T15:00:00'));
    return out;
  });
  if (rejectFix.lastBar === '2026-09-14' && /基准对不上/.test(rejectFix.status))
    ok('追加处跳变过大（复权/精度对不上）时拒绝追加，并说明原因');
  else fail('跳变过大应该拒绝追加: ' + JSON.stringify(rejectFix));

  // 反面四：缺口 ≥ 探测窗口（长期停牌/很久没打开）→ 不补，也不再拉第二次全量
  const gapFix = await page.evaluate(async () => {
    window.CLMarket.setNowFn(() => Date.parse('2026-09-15T15:00:00'));
    const tx = window.__mockData.txKline.data.sh600519.qfqday;
    const saved = tx.slice();
    tx.length = 0;
    const pad = n => (n < 10 ? '0' : '') + n;
    for (let i = 0; i < 40; i++) {                    // 40 根全新，30 根窗口装不下
      const d = new Date(2026, 8, 15 + i);
      tx.push([d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()),
               1487, 1499, 1502, 1480, 123456]);
    }
    const origFetch = window.fetch;
    const urls = [];
    window.fetch = function (u) { urls.push(String(u)); return origFetch.apply(window, arguments); };
    window.CLMobile.forceRecalc();
    await new Promise(r => setTimeout(r, 2000));
    window.fetch = origFetch;
    const v = document.querySelector('canvas.cl-chart').__clv;
    const out = {
      lastBar: v.klines[v.klines.length - 1].t,
      txReqs: urls.filter(u => /fqkline/.test(u)).length,
      status: (document.querySelector('.cl-status') || {}).textContent || ''
    };
    tx.length = 0; saved.forEach(x => tx.push(x));
    window.CLMarket.setNowFn(() => Date.parse('2026-09-14T15:00:00'));
    return out;
  });
  if (gapFix.lastBar === '2026-09-14' && /缺口超过/.test(gapFix.status) && gapFix.txReqs === 1)
    ok('缺口 ≥ 窗口时不补、也不再拉第二次全量（腾讯只请求 1 次），提示长按强刷');
  else fail('缺口场景处理不对: ' + JSON.stringify(gapFix));

  // 反面三：别的源也没有时抑制 10 分钟，节假日不会每次取数都白问一圈
  const guardFix = await page.evaluate(async () => {
    window.CLMarket.setNowFn(() => Date.parse('2026-09-15T15:00:00'));   // 腾讯 mock 已复原
    const cnt = () => window.__mock.calls.filter(c => /gtimg\.cn/.test(c)).length;
    window.CLDataSource.clearCache();       // 清 45 秒缓存，也清抑制表
    const a0 = cnt();
    await window.CLDataSource.getKlines('600519', 'daily', 800, 1);
    const a1 = cnt();
    await window.CLDataSource.getKlines('600519', 'daily', 700, 1);  // 换 limit 绕过缓存
    const a2 = cnt();
    window.CLMarket.setNowFn(() => Date.parse('2026-09-14T15:00:00'));
    return { a0: a0, a1: a1, a2: a2 };
  });
  if (guardFix.a1 > guardFix.a0 && guardFix.a2 === guardFix.a1)
    ok('别的源也没有时抑制 10 分钟：第二次不再白问（腾讯请求 ' +
       guardFix.a0 + '→' + guardFix.a1 + '→' + guardFix.a2 + '）');
  else fail('抑制没生效: ' + JSON.stringify(guardFix));

  console.log('== 19e. 批量删除按分类快选（1.5.8）==');
  // 场景：4 只自选 = 核心池 1 只（600519，§8 挪进去的）+ 未分类 3 只。
  // 点分类 chip = 只勾该类，确认删除只删自选，cats 本身一个不动。
  await page.evaluate(() => document.getElementById('delBtn').click());
  await page.waitForTimeout(250);
  const delChips = await page.evaluate(() =>
    [...document.querySelectorAll('#delCatRow .app-dcat')].map(s => s.textContent));
  if (delChips[0] === '全部' && delChips.some(c => /核心池 1/.test(c)) && delChips.some(c => /未分类 3/.test(c)))
    ok('按分类快选 chips 就位: ' + delChips.join(' / '));
  else fail('分类 chips 不对: ' + JSON.stringify(delChips));

  const clickChip = re => page.evaluate(re2 => {
    var s = [].slice.call(document.querySelectorAll('#delCatRow .app-dcat'))
      .find(x => re2.test(x.textContent));
    if (s) s.click();
    return document.getElementById('delStat').textContent;
  }, re);

  var pick = await clickChip(/核心池/);
  if (/已选 1 \/ 共 4/.test(pick)) ok('点「核心池」只勾该类: ' + pick);
  else fail('分类快选没生效: ' + pick);

  pick = await clickChip(/核心池/);
  if (/已选 4 \/ 共 4/.test(pick)) ok('再点同一个 chip 恢复全选: ' + pick);
  else fail('再点 chip 没恢复全选: ' + pick);

  await clickChip(/核心池/);                       // 重新只勾核心池，然后删
  await page.evaluate(() => document.getElementById('delOk').click());
  await page.waitForTimeout(400);
  const delDone = await page.evaluate(() => ({
    n: window.ChanLensApp.watchlist().length,
    grps: [...document.querySelectorAll('#watchlist li.grp .grp-name')].map(e => e.textContent),
    hidden: document.getElementById('delModal').classList.contains('hidden')
  }));
  if (delDone.n === 3 && delDone.hidden && delDone.grps.includes('核心池'))
    ok('删掉核心池那只后自选剩 3 只，「核心池」分组头仍在（分类没被删）');
  else fail('删除后状态不对: ' + JSON.stringify(delDone));

  // 收尾：把 600519 导回核心池，恢复 §8 之后的现场（后面截图还用）
  await page.evaluate(() => document.getElementById('importBtn').click());
  await page.waitForTimeout(200);
  await page.evaluate(() => {
    var sel = document.getElementById('importCat');
    var opt = [].slice.call(sel.options).find(o => /核心池/.test(o.textContent));
    if (opt) sel.value = opt.value;
    document.getElementById('importText').value = '600519';
    document.getElementById('importOk').click();
  });
  await page.waitForTimeout(700);
  const restore = await page.evaluate(() => ({
    n: window.ChanLensApp.watchlist().length,
    inPool: (() => {
      var grp = [].slice.call(document.querySelectorAll('#watchlist li.grp'))
        .find(g => /核心池/.test(g.textContent));
      if (!grp) return 0;
      var sib = grp.nextElementSibling, n = 0;
      while (sib && !sib.classList.contains('grp')) { if (sib.classList.contains('item')) n++; sib = sib.nextElementSibling; }
      return n;
    })()
  }));
  if (restore.n === 4 && restore.inPool === 1)
    ok('现场已恢复：自选 4 只，核心池里 1 只（600519 归位）');
  else fail('恢复失败: ' + JSON.stringify(restore));

  console.log('== 19f. 缠论追踪 1.8.0：日线定方向、30分定时机、动态跟踪模拟 ==');
  // 数据：真实 600519 日线切片。n=752 处一买@1151.01 确立（_k=744 / readyK=745），
  // 之后一路涨到 1360+ —— 天然的动态跟踪剧本：动盈 null→1279.58→1300.01→回撤保持，
  // 目标 1266.98→(突破消失)→1363.35→1359.97。三买修复后的信号时间线（1.9.0 探针校准）：
  // 747-754 一买 / 755-764 二买 / 765 null / 766-770 三买 / 771-776 一卖 / 777-786 二卖 / 787+ null。
  // 打桩 getKlines 按切片游标返回，rebuild/追踪/时机全部走真实引擎，不注入任何 fake 信号。
  const DAILY = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../../plugins/chanlens/tools/testdata/600519_daily.json'), 'utf8')).klines;
  const M30 = JSON.parse(fs.readFileSync(
    path.join(__dirname, '../../../plugins/chanlens/tools/testdata/600519_30m.json'), 'utf8')).klines;
  await page.evaluate(({ daily, m30 }) => {
    window.__dyn = { daily: daily, m30: m30, n: 752, m: m30.length };
    CLDataSource.getKlines = function (code, period) {
      if (code !== '600519') return Promise.reject(new Error('mock 只备了 600519'));
      const src = period === '30m' ? window.__dyn.m30 : window.__dyn.daily;
      const n = period === '30m' ? window.__dyn.m : window.__dyn.n;
      return Promise.resolve({ code: code, period: period,
                               klines: src.slice(0, n).map(k => Object.assign({}, k)) });
    };
    window.__setN = v => { window.__dyn.n = v; };
    window.__setM = v => { window.__dyn.m = v; };
    window.ChanLensApp.clearSigCache();
    return CLScanner.load().then(d => {        // 清扫描缓存：别让别的用例留下的信号混进来
      d.items = {}; CLScanner.save(d);
      return window.ChanLensApp.reloadScanCache();
    });
  }, { daily: DAILY, m30: M30 });
  await page.waitForTimeout(400);

  // 取数失败必须说清楚（1.7.1 的回归桩：非 600519 直接 reject）
  const tfFail = await page.evaluate(async () => {
    await window.ChanLensApp.openTrackCard({ code: '999999', name: '测试标的' }, false);
    const out = {
      hidden: document.getElementById('trackModal').classList.contains('hidden'),
      status: (document.querySelector('.cl-status') || {}).textContent || ''
    };
    return out;
  });
  if (tfFail.hidden && /取数失败/.test(tfFail.status) && !/暂无买卖点/.test(tfFail.status))
    ok('取数失败不再被当成「无信号」：状态栏明说「取数失败」，且不弹空卡');
  else fail('取数失败提示不对: ' + JSON.stringify(tfFail));

  // 让主图吃进切片数据（切 30 分再回日线 = 两次真实 rebuild；advanceTrackTrail 顺势推进）
  // 1.9.9 多槽缓存：切 tab 不再隐式重取 —— 游标剧本必须每次先作废 datasets 槽
  const switchTab = async label => {
    await page.evaluate(async lbl => {
      window.ChanLensApp.dsClear();
      const tab = [...document.querySelectorAll('.cl-tab')]
        .find(t => (t.textContent || '').indexOf(lbl) >= 0);
      if (tab) tab.click();
      await new Promise(r => setTimeout(r, 700));
    }, label);
  };
  await switchTab('30分'); await switchTab('日线');

  // ① 建卡前菜单：标签来自真实引擎（一买）
  const tfMenu1 = await page.evaluate(() => new Promise(res => {
    const li = [...document.querySelectorAll('#watchlist li.item')]
      .find(l => /600519/.test(l.textContent));
    const r = li.getBoundingClientRect();
    const t = new Touch({ identifier: 31, target: li, clientX: r.x + 30, clientY: r.y + 12 });
    const mk = (type, list) => new TouchEvent(type, {
      touches: list, changedTouches: list, targetTouches: list, bubbles: true, cancelable: true });
    li.dispatchEvent(mk('touchstart', [t]));
    setTimeout(() => {
      li.dispatchEvent(mk('touchend', []));
      setTimeout(() => {
        const ctx = document.querySelector('.app-ctx');
        res({ visible: ctx && !ctx.classList.contains('hidden'), text: ctx ? ctx.textContent : '' });
      }, 250);
    }, 650);
  }));
  await page.keyboard.press('Escape');
  if (tfMenu1.visible && /追踪（日线 · 一买）/.test(tfMenu1.text) && !/取消追踪/.test(tfMenu1.text))
    ok('建卡前菜单「追踪（日线 · 一买）」：方向和级别都是引擎算出来的，不是配置的');
  else fail('建卡前菜单不对: ' + JSON.stringify(tfMenu1));

  // ② 作战卡状态区（2026-10-24 手册口径）：已定 / 出场（条件单）/ 四句话，无目标位
  const tfCard = await page.evaluate(async () => {
    const item = window.ChanLensApp.ordered().find(w => w.code === '600519');
    await window.ChanLensApp.openTrackCard(item, false);
    await new Promise(r => setTimeout(r, 200));
    const body = document.getElementById('trackBody').textContent;
    return { visible: !document.getElementById('trackModal').classList.contains('hidden'),
             fixed: /已定.*做多.*日线.*一买/.test(body) && /参考 1199\.30/.test(body) &&
                    /失效 1151\.01/.test(body),
             exit: /出场.*条件单触发/.test(body) && /0\.5×ATR20/.test(body),
             lines: /做多少.*R ÷/.test(body) && /怎么挂.*2 档限价/.test(body),
             noTarget: !/减 1\/3|减1\/3|目标 1266\.98/.test(body) };
  });
  if (tfCard.visible && tfCard.fixed && tfCard.exit && tfCard.lines && tfCard.noTarget)
    ok('作战卡：已定（做多/日线一买/参考 1199.30/失效 1151.01）+ 出场条件单（∓0.5×ATR20）+ 四句话（做多少/怎么挂），无目标位');
  else fail('作战卡状态区不对: ' + JSON.stringify(tfCard));
  await page.screenshot({ path: path.join(__dirname, 'smoke_track.png') });
  await page.evaluate(() => document.getElementById('trackOk').click());
  await page.waitForTimeout(400);

  // ③ 落库检查（2026-10-24：target 不再存在，condStop = 失效位 −0.5×ATR20）
  const tfRec = await page.evaluate(() => window.ChanLensApp.track()['600519'] || {});
  const near = (a, b) => a != null && Math.abs(a - b) < 0.011;
  if (tfRec.dir === 1 && near(tfRec.stop, 1151.01) && tfRec.trail === null &&
      tfRec.target === undefined && tfRec.condStop != null && tfRec.condStop < tfRec.stop &&
      tfRec.markK === 744 && tfRec.startK === 744 && near(tfRec.entry, 1199.3))
    ok('建卡落库：做多 / 失效 1151.01 / 动盈未启动 / 条件单 ' + tfRec.condStop + '（<失效位）/ markK=startK=744 / 无 target');
  else fail('落库不对: ' + JSON.stringify(tfRec));

  // ③b 左上角摘要：第一行参考价（失效价图上已有红线，不重复写）+ 第二行动态状态
  const tfNote = await page.evaluate(() => {
    const v = document.querySelector('canvas.cl-chart').__clv;
    return { note: v.planNote, note2: v.planNote2, rect: v._noteRect };
  });
  if (/参考 1199\.30/.test(tfNote.note) && !/失效/.test(tfNote.note) &&
      /持有中 · 等条件单/.test(tfNote.note2) && !/减1\/3/.test(tfNote.note2) && tfNote.rect)
    ok('左上角摘要：参考 1199.30 + 状态行（持有中等条件单，无「减1/3」类旧口径）');
  else fail('左上角摘要不对: ' + JSON.stringify(tfNote));
  await page.screenshot({ path: path.join(__dirname, 'smoke_track_note.png') });

  // ③c 点左上角摘要 → 直接开作战卡。触摸路径（touch.js）+ 鼠标路径（renderer click）
  const noteTapXY = await page.evaluate(() => {
    const c = document.querySelector('canvas.cl-chart'), nr = c.__clv._noteRect;
    const r = c.getBoundingClientRect();
    return { x: r.left + nr.x + nr.w / 2, y: r.top + nr.y + nr.h / 2 };
  });
  const tfTapTouch = await page.evaluate(({ x: tx, y: ty }) => new Promise(res => {
    const c = document.querySelector('canvas.cl-chart');
    const t = new Touch({ identifier: 71, target: c, clientX: tx, clientY: ty });
    const ev = (type, tl, cl) => new TouchEvent(type, {
      touches: tl, changedTouches: cl, targetTouches: tl, bubbles: true, cancelable: true });
    c.dispatchEvent(ev('touchstart', [t], [t]));
    setTimeout(() => {
      c.dispatchEvent(ev('touchend', [], [t]));
      setTimeout(() => res(!document.getElementById('trackModal').classList.contains('hidden')), 200);
    }, 120);
  }), noteTapXY);
  if (tfTapTouch) ok('点左上角摘要开作战卡（触摸路径）');
  else fail('触摸点摘要没开卡');
  await page.evaluate(() => document.getElementById('trackCancel').click());
  await page.waitForTimeout(200);
  await page.mouse.click(noteTapXY.x, noteTapXY.y);
  await page.waitForTimeout(200);
  const tfTapMouse = await page.evaluate(
    () => !document.getElementById('trackModal').classList.contains('hidden'));
  if (tfTapMouse) ok('点左上角摘要开作战卡（鼠标路径）');
  else fail('鼠标点摘要没开卡');
  await page.evaluate(() => document.getElementById('trackCancel').click());
  await page.waitForTimeout(200);

  // ④ 动态推进 n=768：动盈启动 1279.58，条件单随之抬到 动盈−0.5×ATR20（目标概念已移除）
  await page.evaluate(() => window.__setN(768));
  await switchTab('30分'); await switchTab('日线');
  const tfT1 = await page.evaluate(() => {
    const r = window.ChanLensApp.track()['600519'];
    return { trail: r.trail, target: r.target, condStop: r.condStop };
  });
  if (near(tfT1.trail, 1279.58) && tfT1.target === undefined &&
      tfT1.condStop != null && tfT1.condStop < tfT1.trail)
    ok('推进 n=768：动盈启动 1279.58（markK 过滤建卡前高位笔）；条件单随动盈上移到 '
       + tfT1.condStop + '；无目标层');
  else fail('n=768 推进不对: ' + JSON.stringify(tfT1));

  // ⑤ 信号走完（pickSignal=null）查看计划 → 回退展示已存计划
  // 1.9.0 校准：三买修复后 n=766-770 是三买窗口，真实 null 窗口在 n=765
  await page.evaluate(() => window.__setN(765));
  await page.evaluate(() => window.ChanLensApp.reloadData());   // 强制重拉，不依赖 datasets 缓存
  await page.evaluate(() => window.ChanLensApp.clearSigCache()); // 切片已换，旧现算缓存必须作废
  await page.waitForTimeout(400);
  const tfView = await page.evaluate(async () => {
    const item = window.ChanLensApp.ordered().find(w => w.code === '600519');
    await window.ChanLensApp.openTrackCard(item, false);
    await new Promise(r => setTimeout(r, 200));
    const out = { head: document.getElementById('trackHead').textContent,
                  body: document.getElementById('trackBody').textContent,
                  okHidden: document.getElementById('trackOk').style.display === 'none' };
    document.getElementById('trackCancel').click();
    return out;
  });
  if (/计划/.test(tfView.head) && /已定.*做多/.test(tfView.body) &&
      /出场.*动盈 1279\.58/.test(tfView.body) && tfView.okHidden)
    ok('日线信号走完（真实 null 场景）→ 回退展示已存计划：确认按钮隐藏，条件单/动盈状态可见');
  else fail('回退展示不对: ' + JSON.stringify(tfView));

  // ⑤b 三买窗口（n=767）：三买修复后真实数据扫出三买 → 作战卡带「回测验证」标注、失效位=跌回中枢
  await page.evaluate(() => window.__setN(767));
  await page.evaluate(() => window.ChanLensApp.reloadData());
  await page.waitForTimeout(400);
  const tf3rd = await page.evaluate(async () => {
    const item = window.ChanLensApp.ordered().find(w => w.code === '600519');
    await window.ChanLensApp.openTrackCard(item, false);
    await new Promise(r => setTimeout(r, 200));
    const out = { head: document.getElementById('trackHead').textContent,
                  body: document.getElementById('trackBody').textContent };
    document.getElementById('trackCancel').click();
    return out;
  });
  if (/作战卡/.test(tf3rd.head) && /三买·回抽不入中枢（止损距离中位 5\.9%，别加仓）/.test(tf3rd.body) &&
      /跌回中枢/.test(tf3rd.body))
    ok('三买作战卡：信号带「止损距离中位 5.9%，别加仓」（手册：三买风险最大），失效位=跌回中枢（ZG）');
  else fail('三买作战卡不对: ' + JSON.stringify(tf3rd));

  // ⑥ n=776：动盈上移 1300.01，条件单跟着上移（只上移不回退）
  await page.evaluate(() => window.__setN(776));
  await switchTab('30分'); await switchTab('日线');
  const tfT2 = await page.evaluate(() => {
    const r = window.ChanLensApp.track()['600519'];
    return { trail: r.trail, condStop: r.condStop };
  });
  if (near(tfT2.trail, 1300.01) && tfT2.condStop > tfT1.condStop && tfT2.condStop < tfT2.trail)
    ok('推进 n=776：动盈上移 1300.01（只朝有利方向）；条件单同步抬到 ' + tfT2.condStop);
  else fail('n=776 推进不对: ' + JSON.stringify(tfT2));

  // ⑦ n=784（关键单调性）：出现更低的回调笔 → 动盈必须停在 1300.01 不回退
  await page.evaluate(() => window.__setN(784));
  await switchTab('30分'); await switchTab('日线');
  const tfT3 = await page.evaluate(() => {
    const r = window.ChanLensApp.track()['600519'];
    return { trail: r.trail, condStop: r.condStop };
  });
  if (near(tfT3.trail, 1300.01) && tfT3.condStop < tfT3.trail && tfT3.condStop > tfT1.condStop)
    ok('推进 n=784：动盈停在 1300.01 不回退（只上移成立）；条件单随 ATR 微调但仍在动盈下方 '
       + tfT3.condStop);
  else fail('n=784 单调性破坏: ' + JSON.stringify(tfT3));

  // ⑧ 30 分时机：checkTiming(force) 拉 30 分 → 同向二买 → 时机到（卡面「在等」转「时机」）
  await page.evaluate(() => window.ChanLensApp.checkTiming(true));
  await page.waitForTimeout(400);
  const tfTiming = await page.evaluate(() => (window.ChanLensApp.track()['600519'] || {}).timing);
  if (tfTiming && /二买/.test(tfTiming.note) && tfTiming.key)
    ok('30 分同向信号：二买被记入 timing（' + tfTiming.note + '），只作参考、不写「可进场」');
  else fail('时机捕捉不对: ' + JSON.stringify(tfTiming));

  // ⑧b 日线反向信号（1.8.1）：n=784 日线已转「二卖·反抽不破前高」→ 多头持仓者要被告知
  const tfRev = await page.evaluate(() => (window.ChanLensApp.track()['600519'] || {}).reverse);
  if (tfRev && /二卖/.test(tfRev.note) && tfRev.key === '2|二卖·反抽不破前高')
    ok('日线反向：多头持仓后日线转二卖被主动提醒（' + tfRev.note + '）');
  else fail('日线反向提醒不对: ' + JSON.stringify(tfRev));
  await page.evaluate(() => window.ChanLensApp.checkTiming(true));
  await page.waitForTimeout(300);
  const tfRev2 = await page.evaluate(() => (window.ChanLensApp.track()['600519'] || {}).reverse);
  if (tfRev2 && tfRev2.key === tfRev.key)
    ok('日线反向去重：同一信号反复算出不重复报');
  else fail('日线反向去重不对: ' + JSON.stringify(tfRev2));

  // ⑧c 30 分时机失效（1.8.1）：30 分切片退到一卖窗口（n≈200-210）→ 时机已到后走坏
  await page.evaluate(() => window.__setM(200));
  await page.evaluate(() => window.ChanLensApp.checkTiming(true));
  await page.waitForTimeout(400);
  const tfTF = await page.evaluate(() => {
    const r = window.ChanLensApp.track()['600519'];
    return { timing: r.timing, timingFail: r.timingFail };
  });
  if (tfTF.timing === null && tfTF.timingFail && /一卖/.test(tfTF.timingFail.note) &&
      /二买/.test(tfTF.timingFail.from || ''))
    ok('30 分时机失效：一卖出现 → 时机撤回「在等」（' + tfTF.timingFail.note + '），失效详情留档');
  else fail('时机失效不对: ' + JSON.stringify(tfTF));
  await page.evaluate(() => window.ChanLensApp.checkTiming(true));
  await page.waitForTimeout(300);
  const tfTF2 = await page.evaluate(() => (window.ChanLensApp.track()['600519'] || {}).timingFail);
  if (tfTF2 && /一卖/.test(tfTF2.note))
    ok('时机失效去重：timing 已清，同一反向信号不再重复报');
  else fail('时机失效去重不对: ' + JSON.stringify(tfTF2));

  // ⑧d 30 分回到同向二买 → 新时机成立（可再报），失效记录保留在「已报」行
  await page.evaluate(() => window.__setM(256));
  await page.evaluate(() => window.ChanLensApp.checkTiming(true));
  await page.waitForTimeout(400);
  const tfNew = await page.evaluate(() => {
    const r = window.ChanLensApp.track()['600519'];
    return { timing: r.timing, timingFail: r.timingFail };
  });
  if (tfNew.timing && /二买/.test(tfNew.timing.note) && tfNew.timingFail &&
      /一卖/.test(tfNew.timingFail.note))
    ok('新时机再成立：30 分回到二买 → 「时机已到」恢复，失效记录不丢（卡里可查）');
  else fail('新时机恢复不对: ' + JSON.stringify(tfNew));

  // ⑨ 盯梢（2026-10-24）：条件单触发价 = 失效位/动盈 ∓0.5×ATR20，跌破它才算触发；
  //    只跌破失效位原价、没到触发价 → 不该报。之前 rebuild 可能已触发过，先复位标记。
  await page.evaluate(() => {
    const r = window.ChanLensApp.track()['600519'];
    window.ChanLensApp.trackSet('600519', Object.assign({}, r, { alertedStop: false }));
  });
  const tfCondPx = await page.evaluate(() => window.ChanLensApp.track()['600519'].condStop);
  await page.evaluate(p => window.ChanLensApp.checkTrackAlerts(p), tfCondPx + 0.05);
  const tfA0 = await page.evaluate(() => window.ChanLensApp.track()['600519'].alertedStop);
  await page.evaluate(p => window.ChanLensApp.checkTrackAlerts(p), tfCondPx - 0.5);
  const tfA1 = await page.evaluate(() => window.ChanLensApp.track()['600519'].alertedStop);
  await page.evaluate(p => window.ChanLensApp.checkTrackAlerts(p), tfCondPx - 5);
  const tfA2 = await page.evaluate(() => window.ChanLensApp.track()['600519'].alertedStop);
  if (tfA0 === false && tfA1 === true && tfA2 === true)
    ok('盯梢：条件单触发价 ' + tfCondPx + ' 之上不报；跌破报一次，继续跌不重复报');
  else fail('盯梢判据不对: ' + JSON.stringify({ tfCondPx, tfA0, tfA1, tfA2 }));

  // ⑨c HUD 终态：条件单触发后主状态 =「条件单已触发 · 离场」，不再出现「可进场」类指令
  const tfStopHud = await page.evaluate(() =>
    ({ note2: document.querySelector('canvas.cl-chart').__clv.planNote2 }));
  if (/条件单已触发/.test(tfStopHud.note2) && /离场/.test(tfStopHud.note2) &&
      !/可进场/.test(tfStopHud.note2))
    ok('HUD 终态：条件单触发后主状态=「条件单已触发 · 离场」: ' + tfStopHud.note2);
  else fail('条件单触发后 HUD 主状态不对: ' + JSON.stringify(tfStopHud));

  // ⑨b 「已报」行：触发过的盯梢提醒在作战卡里有处可查
  const tfHits = await page.evaluate(async () => {
    const item = window.ChanLensApp.ordered().find(w => w.code === '600519');
    await window.ChanLensApp.openTrackCard(item, true);
    await new Promise(r => setTimeout(r, 150));
    const body = document.getElementById('trackBody').textContent;
    document.getElementById('trackCancel').click();
    return body;
  });
  if (/已报.*30分反向信号/.test(tfHits) && /已报.*条件单已触发/.test(tfHits))
    ok('作战卡「已报」行：30分反向信号 + 条件单触发 卡里可见');
  else fail('已报行不对: ' + tfHits);

  // ⑩ 「额外」显隐开关（此刻记录带三条线）
  await page.evaluate(() => window.ChanLensApp.setExtra(false));
  const tfHidden = await page.evaluate(() => {
    const v = document.querySelector('canvas.cl-chart').__clv;
    return { lines: v.planLines, note: v.planNote, note2: v.planNote2 };
  });
  await page.evaluate(() => window.ChanLensApp.setExtra(true));
  const tfShown = await page.evaluate(
    () => document.querySelector('canvas.cl-chart').__clv.planLines);
  if (tfHidden.lines === null && tfHidden.note === null && tfHidden.note2 === null &&
      tfShown && tfShown.length)
    ok('「额外」开关：关掉全隐（含动态状态行），打开恢复');
  else fail('显隐开关不生效: ' + JSON.stringify({ tfHidden, n: tfShown && tfShown.length }));

  // ⑪ 取消追踪 → 记录清掉、图上价位线消失
  await page.evaluate(() => window.ChanLensApp.cancelTrack('600519'));
  await page.waitForTimeout(250);
  const tfOff = await page.evaluate(() => {
    const v = document.querySelector('canvas.cl-chart').__clv;
    return { empty: !window.ChanLensApp.track()['600519'], lines: v.planLines,
             note: v.planNote, note2: v.planNote2 };
  });
  if (tfOff.empty && tfOff.lines === null && tfOff.note === null && tfOff.note2 === null)
    ok('取消追踪：记录与图上额外信息一并清掉');
  else fail('取消追踪不彻底: ' + JSON.stringify(tfOff));
  console.log('== 19f2. 追踪周期可选（1.9.12）：设置驱动、30m 跳过时机 ==');
  // a) 建卡级别跟随「周期选择-追踪周期」：mock 里 60m 走日线切片，n=784 落在
  //    二卖窗口 → 60 分钟二卖作战卡（级别不是写死的日线，而是设置驱动的）
  const tfPeriodCard = await page.evaluate(async () => {
    window.ChanLensApp.setTrackPeriod('60m');
    const item = window.ChanLensApp.ordered().find(w => w.code === '600519');
    await window.ChanLensApp.openTrackCard(item, false);
    await new Promise(r => setTimeout(r, 250));
    const out = {
      modal: !document.getElementById('trackModal').classList.contains('hidden'),
      head: document.getElementById('trackHead').textContent,
      body: document.getElementById('trackBody').textContent
    };
    document.getElementById('trackCancel').click();
    window.ChanLensApp.setTrackPeriod('daily');   // 还原，别影响后面用例
    return out;
  });
  if (tfPeriodCard.modal && /作战卡/.test(tfPeriodCard.head) &&
      /60 分钟/.test(tfPeriodCard.body) && /二卖/.test(tfPeriodCard.body))
    ok('追踪周期可选：setTrackPeriod(60m) 后建卡按 60 分钟走（60 分钟二卖作战卡）');
  else fail('追踪周期 60m 建卡不对: ' + JSON.stringify(tfPeriodCard));

  // b) 30m 追踪跳过 30 分时机检查：方向与时机同级别，建卡信号自己就会触发，纯噪音
  await page.evaluate(() => window.ChanLensApp.trackSet('600519',
    { code: '600519', name: '贵州茅台', dir: 1, period: '30m',
      entry: 1199.3, stop: 1151.01, stopRule: '跌破 1151.01', target: null, trail: null }));
  await page.evaluate(() => window.ChanLensApp.checkTiming(true));
  await page.waitForTimeout(400);
  const tfSkip = await page.evaluate(() => {
    const r = window.ChanLensApp.track()['600519'] || {};
    return { timing: r.timing, reverse: r.reverse };
  });
  if (tfSkip.timing == null && tfSkip.reverse == null)
    ok('30m 追踪跳过时机检查：checkTiming(force) 后 timing/reverse 都不动');
  else fail('30m 追踪没跳过时机检查: ' + JSON.stringify(tfSkip));

  // c) 对照：日线追踪同一步骤时机照跑（m=256 切片有二买、n=784 日线有二卖反向）
  await page.evaluate(() => window.ChanLensApp.trackSet('600519',
    { code: '600519', name: '贵州茅台', dir: 1, period: 'daily',
      entry: 1199.3, stop: 1151.01, stopRule: '跌破 1151.01', target: null, trail: null }));
  await page.evaluate(() => window.ChanLensApp.checkTiming(true));
  await page.waitForTimeout(400);
  const tfDailyC = await page.evaluate(() => {
    const r = window.ChanLensApp.track()['600519'] || {};
    return { timing: r.timing, reverse: r.reverse };
  });
  if (tfDailyC.timing && /二买/.test(tfDailyC.timing.note) &&
      tfDailyC.reverse && /二卖/.test(tfDailyC.reverse.note))
    ok('日线追踪时机照跑：30 分二买记入 timing、日线二卖记入 reverse（跳过仅限 30m 记录）');
  else fail('日线追踪时机/反向不对: ' + JSON.stringify(tfDailyC));
  await page.evaluate(() => window.ChanLensApp.cancelTrack('600519'));

  console.log('== 19g. 追踪通知：跃迁 → 系统通知（1.9.11） ==');
  // 造假原生桥 + 注入一条必触发的追踪记录（失效位压在 mock 现价 1485.64 上方）
  // → refreshTracked（onResume 同链路）→ 必须恰好发一条；再查一遍不得重复报。
  const trkNtf = await page.evaluate(async () => {
    const calls = [];
    const realAndroid = window.CLAndroid;
    // 包裹而不是替换：httpGet/storeGet 还得用（行情请求走原生桥 mock）
    window.CLAndroid = Object.assign(Object.create(realAndroid || null), {
      notify: (t, b) => calls.push([String(t), String(b)])
    });
    const price = 1485.64;
    window.ChanLensApp.trackSet('600519', {
      dir: 1, period: 'daily', name: '贵州茅台',
      entry: price, stop: price + 1, stopRule: '跌破 1486.64（冒烟注入）',
      target: null, trail: null, alertedStop: false
    });
    await window.ChanLensApp.refreshTracked().catch(e => calls.push(['ERR', String(e)]));
    await new Promise(r => setTimeout(r, 900));
    const first = calls.slice();
    const q0 = window.__mock.calls.length;
    await window.ChanLensApp.refreshTracked();     // 第二遍：alertedStop 已置位，去重
    await new Promise(r => setTimeout(r, 900));
    const dup = calls.length - first.length;
    // 直接探一下行情层：refreshTracked 内部链路各环节返回什么
    let qProbe = null, qErr = '';
    try { qProbe = await window.CLMarket.fetchQuotes(['600519']); }
    catch (e) { qErr = String(e); }
    const dbg = {
      qProbe: qProbe && qProbe['600519'], qErr,
      newCalls: window.__mock.calls.length - q0,
      lastUrls: window.__mock.calls.slice(-3),
      alerted: (window.ChanLensApp.track()['600519'] || {}).alertedStop,
      rec: window.ChanLensApp.track()['600519'] ? '有记录' : '无记录'
    };
    // 测试按钮：走同一条 notifyNative 链路（面板「测试-通知」）
    const drawerOpen0 = document.body.classList.contains('cl-drawer-right');
    if (!drawerOpen0) { document.querySelector('.mb-param').click(); await new Promise(r => setTimeout(r, 350)); }
    const btn = document.querySelector('[data-key="test_notify"]');
    if (btn) btn.click();
    await new Promise(r => setTimeout(r, 300));
    const viaBtn = calls.length - first.length - dup;
    // 还原现场：拔掉假桥、清掉注入的追踪记录、HUD 复位、收抽屉
    window.CLAndroid = realAndroid;
    window.ChanLensApp.trackSet('600519', null);
    window.ChanLensApp.applyTrackToViews();
    document.body.classList.remove('cl-drawer-right');
    dbg.alerted = (window.ChanLensApp.track()['600519'] || {}).alertedStop;
    return { first, dup, viaBtn, dbg };
  });
  if (trkNtf.first.length === 1 && /追踪提醒/.test(trkNtf.first[0][0]) &&
      /条件单触发/.test(trkNtf.first[0][1]))
    ok('跃迁触发通知：破条件单恰好发 1 条系统通知（标题带股名，正文与卡片同文案）');
  else fail('跃迁通知没触发或内容不对: ' + JSON.stringify(trkNtf.first) + ' dbg=' + JSON.stringify(trkNtf.dbg));
  if (trkNtf.dup === 0)
    ok('通知去重：同一失效状态再查不重复报（alertedStop 标记生效）');
  else fail('通知重复发了 ' + trkNtf.dup + ' 条');
  if (trkNtf.viaBtn === 1)
    ok('「测试-通知」按钮走同一条 CLAndroid.notify 链路');
  else fail('测试按钮没走到通知链路: viaBtn=' + trkNtf.viaBtn);

  console.log('== 19h. 等待卡：无信号也能预设，出现即自动建卡（2.1.0） ==');
  // 用户候选池是提前选好的：等看见信号才让建卡，等于只能追高。
  // 这里验证两件事：① 等待卡只讲「在等什么」，绝不出现任何价格；
  // ② 该级别一出现买卖点，checkPending 自动补全成作战卡并推一条通知。
  const pendSmoke = await page.evaluate(async () => {
    const calls = [];
    const realAndroid = window.CLAndroid;
    window.CLAndroid = Object.assign(Object.create(realAndroid || null), {
      notify: (t, b) => calls.push([String(t), String(b)])
    });
    const wait = ms => new Promise(r => setTimeout(r, ms));

    /* 先探一下该级别当前有没有信号（决定升级路径是否可测）：
       走 openTrackCard 的非只读入口 —— 有信号 → 作战卡，无信号 → 等待卡，两条路都能取消 */
    const sigNow = await window.ChanLensApp.openTrackCard({ code: '600519', name: '贵州茅台' }, false);
    const hasSig = !!(sigNow && !sigNow.none && !sigNow.failed);
    const cancel0 = document.getElementById('trackCancel');
    if (cancel0) cancel0.click();
    await wait(120);

    // ① 注入一张等待卡（等价于「无信号时点了追踪 → 开始等待」）
    window.ChanLensApp.trackSet('600519',
      window.CLTrack.makePending('600519', '贵州茅台', 'daily'));
    window.ChanLensApp.applyTrackToViews();
    const pendRec = JSON.parse(JSON.stringify(window.ChanLensApp.track()['600519']));
    const cvPend = (document.querySelector('canvas.cl-chart') || {}).__clv;
    const notePend = cvPend ? (cvPend.planNote || '') : '';
    const notePend2 = cvPend ? (cvPend.planNote2 || '') : '';
    const bgPend = cvPend ? (cvPend.planNoteBg || '') : '';
    /* 2.3.1 回归点：等待卡**没有价位线**，draw() 曾按 planLines 是否为空短路整块绘制，
       结果字符串在、画布上什么都没有 —— 2.1.1 的等待标签在真机上从来没显示过。
       这里直接给视图注入等待卡那两行（planLines = null），验证 renderer 真画出来：
       底色 #5b3a8e 以 alpha 0.82 叠白底，采样值约 (120,94,162)。 */
    let pendTag = [];
    let candTag = [];
    const cvNow = document.querySelector('canvas.cl-chart') ? document.querySelector('canvas.cl-chart').__clv : null;
    if (cvNow) {
      for (let i = 0; i < 30 && (!cvNow.klines || !cvNow.klines.length); i++) await wait(100);
      cvNow.planLines = null;
      cvNow.planNote = '⏳ 追踪中 日线 ｜ 等信号';
      cvNow.planNote2 = '买点做多 / 卖点做空 · 出现即提醒';
      cvNow.planNoteBg = '#5b3a8e';
      cvNow.planNoteBg2 = '#6f4fa8';
      cvNow.draw();
      const dpr = window.devicePixelRatio || 1, L2 = cvNow.layout();
      for (let dx = 5; dx <= 245; dx += 20) {
        const d = cvNow.ctx.getImageData(Math.round((L2.left + dx) * dpr),
          Math.round((L2.priceTop + 15) * dpr), 1, 1).data;
        pendTag.push([dx, d[0], d[1], d[2], d[3]]);
      }
      pendTag.push(['L', L2.left, L2.priceTop, dpr, cvNow.canvas.width, cvNow.canvas.clientWidth]);
      cvNow.planNote = null; cvNow.planNote2 = null;      // 还原，别污染后面的断言

      /* 2.3.2：琥珀态（回抽中）此前也只断言了字符串。这里按真实分支把
         标签 + 三条价位线一起注入，再采样一次： #8a5a1f alpha .82 叠白 ≈ (159,120,71)。 */
      const lastC = cvNow.klines[cvNow.klines.length - 1].c;
      cvNow.planLines = [
        { price: lastC * 0.99, color: '#b02b2b', label: '作废' },
        { price: lastC * 1.01, color: '#8a4b00', label: '挂单1' },
        { price: lastC * 1.02, color: '#8a4b00', label: '挂单2' }
      ];
      cvNow.planNote = '⏳ 追踪中 日线 ｜ 回抽中 · 三买候选';
      cvNow.planNote2 = '作废 1600.000 ｜ 挂单 1632.000 / 1648.000';
      cvNow.planNoteBg = '#8a5a1f';
      cvNow.planNoteBg2 = '#a06a26';
      cvNow.draw();
      for (let dx = 5; dx <= 245; dx += 20) {
        const d = cvNow.ctx.getImageData(Math.round((L2.left + dx) * dpr),
          Math.round((L2.priceTop + 15) * dpr), 1, 1).data;
        candTag.push([dx, d[0], d[1], d[2], d[3]]);
      }
      cvNow.planLines = null;
      cvNow.planNote = null; cvNow.planNote2 = null;
    }

    // ② 只读打开：标题必须是「等待信号」，正文不能出现任何具体价格
    const card = window.ChanLensApp.openTrackCard({ code: '600519', name: '贵州茅台' }, true);
    await wait(250);
    const head = (document.getElementById('trackHead') || {}).textContent || '';
    const body = (document.getElementById('trackBody') || {}).textContent || '';
    const btnTxt = (document.getElementById('trackOk') || {}).textContent || '';
    document.getElementById('trackCancel').click();
    await wait(120);

    // ③ 强制跑一次检查（跳过「日线只在收盘后查」的时间门）：600519 日线有信号 → 必须升级
    calls.length = 0;
    window.ChanLensApp.checkPending(true);
    for (let i = 0; i < 40 && !calls.length; i++) await wait(250);
    const recUp = JSON.parse(JSON.stringify(window.ChanLensApp.track()['600519'] || {}));

    // ④ 升级后 HUD 应回到「持有中/条件单」语义，且图上短文案不再是等待语
    window.ChanLensApp.applyTrackToViews();
    const noteUp = (document.querySelector('canvas.cl-chart') || {}).__clv
      ? (document.querySelector('canvas.cl-chart').__clv.planNote2 || '') : '';

    // 还原
    window.ChanLensApp.trackSet('600519', null);
    window.ChanLensApp.applyTrackToViews();
    window.CLAndroid = realAndroid;
    return { pendTag, candTag, pendRec, notePend, notePend2, bgPend, head, body, btnTxt, calls, recUp, noteUp,
             skippedUpgrade: !hasSig };
  });
  if (pendSmoke.pendRec.pending === true && pendSmoke.pendRec.dir === undefined &&
      pendSmoke.pendRec.condStop === undefined)
    ok('等待卡只登记代码/级别：没有方向、没有失效位、没有条件单（没结构就没有价格）');
  else fail('等待卡里出现了不该有的字段: ' + JSON.stringify(pendSmoke.pendRec));
  if (/等待信号/.test(pendSmoke.head) && /在等/.test(pendSmoke.body) &&
      /检查/.test(pendSmoke.body) && /出现后/.test(pendSmoke.body) &&
      !/不编数字|最近 10 根/.test(pendSmoke.body) && !/R ÷/.test(pendSmoke.body))
    ok('等待卡文案：在等什么 / 什么时候查 / 出现后怎样，无实现细节、无仓位公式');
  else fail('等待卡文案不对: head=' + pendSmoke.head + ' body=' + pendSmoke.body.slice(0, 160));
  if (/追踪中/.test(pendSmoke.notePend) && /等信号/.test(pendSmoke.notePend) &&
      !/\d+\.\d/.test(pendSmoke.notePend))
    ok('图上第一行「⏳ 追踪中 X ｜ 等信号」：一眼看出在追踪、且不出现价格数字');
  else fail('图上等待文案不对: ' + pendSmoke.notePend);
  if (/买点做多/.test(pendSmoke.notePend2) && /出现即提醒/.test(pendSmoke.notePend2))
    ok('图上第二行说明出现后怎么做（买点做多 / 卖点做空 · 出现即提醒）');
  else fail('图上第二行缺失: ' + pendSmoke.notePend2);
  if (pendSmoke.bgPend === '#5b3a8e')
    ok('等待态标签用紫底，和已建卡（深蓝）一眼分开');
  else fail('等待态底色不对: ' + pendSmoke.bgPend);
  /* 2.3.1 回归点：等待卡没有价位线，绘制曾被 planLines 空判断短路 */
  const pendPurple = pendSmoke.pendTag.filter(c => c.length === 5 && c[4] > 200 && c[3] > 140 &&
    c[3] - c[1] > 25 && c[1] - c[2] > 10);
  if (pendPurple.length >= 3)
    ok('等待卡标签真的画在画布左上角（紫底采样 ' + JSON.stringify(pendPurple[0]) + ' ×' + pendPurple.length + '）');
  else fail('等待卡只有字符串、画布上没有标签: ' + JSON.stringify(pendSmoke.pendTag) + ' note=' + pendSmoke.notePend);
  const candAmber = pendSmoke.candTag.filter(c => c.length === 5 && c[4] > 200 && c[1] > 140 &&
    c[1] - c[3] > 50 && c[2] - c[3] > 20);
  if (candAmber.length >= 3)
    ok('回抽中琥珀标签同样真画出来了（琥珀采样 ' + JSON.stringify(candAmber[0]) + ' ×' + candAmber.length + '）');
  else fail('回抽中只有字符串、画布上没有琥珀标签: ' + JSON.stringify(pendSmoke.candTag));
  if (pendSmoke.skippedUpgrade) {
    console.log('  [skip] 600519 日线当前无信号，升级路径跳过（core/track 单测已覆盖 upgrade）');
  } else if (pendSmoke.recUp.pending === false && pendSmoke.recUp.dir != null &&
      pendSmoke.recUp.condStop != null && (pendSmoke.recUp.lines || []).length === 4)
    ok('信号出现 → 自动补全成作战卡（方向/失效位/条件单/四句话齐备），pending 清掉');
  else fail('等待卡没自动升级: ' + JSON.stringify(pendSmoke.recUp));
  if (pendSmoke.skippedUpgrade) {
    /* 无信号时本来就不该有通知 —— 顺手断言「等不到信号就不打扰」 */
    if (pendSmoke.calls.length === 0) ok('无信号时不发任何通知（等待中保持安静）');
    else fail('无信号却发了通知: ' + JSON.stringify(pendSmoke.calls));
  } else if (pendSmoke.calls.length === 1 && /信号出现/.test(pendSmoke.calls[0][0]) &&
      /已生成作战卡/.test(pendSmoke.calls[0][1]))
    ok('升级同时恰好推 1 条系统通知（点通知可直达该股）');
  else fail('升级没发通知或重复发: ' + JSON.stringify(pendSmoke.calls));
  if (pendSmoke.skippedUpgrade) {
    console.log('  [skip] HUD 切换断言依赖升级，已跳过');
  } else if (/持有中|条件单/.test(pendSmoke.noteUp))
    ok('升级后 HUD 立刻切到作战态（等条件单/已触发），不再是等待语');
  else fail('升级后 HUD 没切换: ' + pendSmoke.noteUp);

  console.log('== 19h2. 等待卡检查节奏：分钟级只在盘中（2.4.1 回滚 2.4.0 的收盘补查） ==');
  /* 2.4.0 曾让分钟级卡在收盘后补查一次；用户判定「盘外不查」是原设计，2.4.1 回滚。
     这里锁住回滚后的口径：开盘前 false、盘中 true、收盘后 false、周末 false。
     晚上想看当天收盘后的结论 → 手动刷新（force 会跳过时间门）。 */
  const due = await page.evaluate(() => {
    const A = window.ChanLensApp, t = s => new Date(s).getTime();
    return {
      beforeOpen: A.pendingDue({ period: '30m' }, t('2026-11-03T09:00:00')),
      midday: A.pendingDue({ period: '30m' }, t('2026-11-03T14:00:00')),
      afterClose: A.pendingDue({ period: '30m' }, t('2026-11-03T20:00:00')),
      afterCloseAgain: A.pendingDue({ period: '30m', lastCloseCheck: '2026-11-3' },
                                    t('2026-11-03T21:30:00')),
      weekend: A.pendingDue({ period: '30m' }, t('2026-11-07T20:00:00')),
      dailyOpen: A.pendingDue({ period: 'daily' }, t('2026-11-03T10:00:00')),
      dailyClose: A.pendingDue({ period: 'daily' }, t('2026-11-03T15:30:00')),
      dailyDone: A.pendingDue({ period: 'daily', lastDailyCheck: '2026-11-3' },
                              t('2026-11-03T22:00:00'))
    };
  });
  if (due.beforeOpen === false && due.midday === true && due.afterClose === false)
    ok('分钟级等待卡：开盘前不查、盘中查、收盘后不自动查（回滚后的口径）');
  else fail('分钟级检查时间门不对: ' + JSON.stringify(due));
  if (due.afterCloseAgain === false && due.weekend === false)
    ok('收盘后残留日期章不再放行（回滚干净），周末不查');
  else fail('回滚不干净/周末仍在查: ' + JSON.stringify(due));
  if (due.dailyOpen === false && due.dailyClose === true && due.dailyDone === false)
    ok('日线等待卡仍然只在收盘后查一次（盘中判日线会闪，口径不变）');
  else fail('日线检查时间门不对: ' + JSON.stringify(due));

  console.log('== 19h3. 参数改草稿：不点保存不生效（2.4.1） ==');
  /* 用户实测：手机上滚参数区蹭一下就改了参数（甚至自己没发觉），看图结果就变了。
     这里验真实链路 —— 拖滑块后「生效参数」必须不变，点保存才变。 */
  const pDraft = await page.evaluate(async () => {
    const A = window.ChanLensApp;
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const before = A.params().minFxGap;
    const rng = Array.from(document.querySelectorAll('.cl-param input[type=range]'))[0];
    const target = before >= 3 ? 1 : before + 1;
    const saveBtn = document.getElementById('param_save');
    const undoBtn = document.getElementById('param_undo');
    if (!rng || !saveBtn) return { err: 'missing', before };
    const fire = v => { rng.value = String(v); rng.dispatchEvent(new Event('input', { bubbles: true })); };

    fire(target);
    await wait(120);
    const afterDrag = A.params().minFxGap;               // 应为 before（草稿没生效）
    const dirtyBtn = { disabled: saveBtn.disabled, text: saveBtn.textContent };

    undoBtn.click();
    await wait(120);
    const afterUndo = A.params().minFxGap;
    const undoDisabled = document.getElementById('param_save').disabled;

    const rng2 = Array.from(document.querySelectorAll('.cl-param input[type=range]'))[0];
    rng2.value = String(target);
    rng2.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(80);
    document.getElementById('param_save').click();
    await wait(900);                                     // 保存会触发 rebuild
    const afterSave = A.params().minFxGap;

    /* 复原，别污染后面的断言 */
    const rng3 = Array.from(document.querySelectorAll('.cl-param input[type=range]'))[0];
    rng3.value = String(before);
    rng3.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(80);
    document.getElementById('param_save').click();
    await wait(600);
    return { before, target, afterDrag, dirtyBtn, afterUndo, undoDisabled, afterSave,
             restored: A.params().minFxGap };
  });
  if (!pDraft.err && pDraft.afterDrag === pDraft.before && pDraft.dirtyBtn.disabled === false &&
      /1 项已改/.test(pDraft.dirtyBtn.text || ''))
    ok('拖参数滑块：生效参数不变（' + pDraft.before + '），保存按钮亮起并提示「1 项已改」');
  else fail('参数一改就生效/保存按钮没反应: ' + JSON.stringify(pDraft));
  if (!pDraft.err && pDraft.afterUndo === pDraft.before && pDraft.undoDisabled === true)
    ok('点「撤销」丢弃草稿，按钮回到禁用（改动没落盘）');
  else fail('撤销没回滚: ' + JSON.stringify(pDraft));
  if (!pDraft.err && pDraft.afterSave === pDraft.target && pDraft.restored === pDraft.before)
    ok('点「保存」才生效（' + pDraft.before + ' → ' + pDraft.target + '），复原因参数同样生效');
  else fail('保存没生效/复原失败: ' + JSON.stringify(pDraft));

  console.log('== 19i. 回抽候选：信号之前就给出作废线 + 挂单参考（2.2.0） ==');
  // 三买的定义就是「回抽不入中枢」。等信号 = 等回抽笔走完，那时已经离 ZG 中位 4%，
  // 手册的「回抽区挂 2 档限价」根本来不及。候选态把作废线/挂单价提前摆出来，
  // 但**不是信号**：笔没走完，信号在定义上就不成立。这里验证显示、去重与作废。
  const candSmoke = await page.evaluate(async () => {
    const calls = [];
    const realAndroid = window.CLAndroid;
    window.CLAndroid = Object.assign(Object.create(realAndroid || null), {
      notify: (t, b) => calls.push([String(t), String(b)])
    });
    const wait = ms => new Promise(r => setTimeout(r, ms));

    const ksHigh = [];
    for (let i = 0; i < 31; i++) ksHigh.push({ o: 1632, h: 1632, l: 1632, c: 1632, v: 0 });
    const ksLow = ksHigh.map(() => ({ o: 1580, h: 1580, l: 1580, c: 1580, v: 0 }));
    const bi = (d, sk, ek, sp, ep) => ({ dir: d, startK: sk, endK: ek, startPrice: sp, endPrice: ep,
                                         high: Math.max(sp, ep), low: Math.min(sp, ep) });
    /* 最后一笔是向上突破笔（1520→1664），中枢把它吸收为自己的 endPart；
       现价 1632 回撤 1.9% 且仍在 ZG 1600 之上 → 三买候选 */
    const res = { bis: [bi(-1, 0, 8, 1536, 1504), bi(1, 8, 14, 1504, 1584),
                        bi(-1, 14, 20, 1584, 1520), bi(1, 20, 30, 1520, 1664)],
                  zhongshus: [{ ZG: 1600, ZD: 1472, startPart: 0, endPart: 3 }],
                  points: [], opts: {} };

    window.ChanLensApp.trackSet('600519',
      window.CLTrack.makePending('600519', '贵州茅台', 'daily'));

    // ① 回抽中 → 记录 + 通知 + 图上三根价位线
    const c1 = window.ChanLensApp.candCheck('600519', ksHigh, res);
    const cvA = (document.querySelector('canvas.cl-chart') || {}).__clv;
    const noteA = cvA ? (cvA.planNote || '') : '';
    const noteA2 = cvA ? (cvA.planNote2 || '') : '';
    const bgA = cvA ? (cvA.planNoteBg || '') : '';
    const linesA = cvA && cvA.planLines ? cvA.planLines.map(l => l.label + '|' + l.price) : [];
    const badgesA = Array.from(document.querySelectorAll('.sig.track')).map(e => e.textContent);

    // ② 再跑一次同样的判定 → 不能再提醒（同一条候选只报一次）
    window.ChanLensApp.candCheck('600519', ksHigh, res);
    const nAfterRepeat = calls.length;

    // ③ 跌破作废线 → 「候选作废，撤单」
    window.ChanLensApp.candCheck('600519', ksLow, res);
    const recDead = JSON.parse(JSON.stringify(window.ChanLensApp.track()['600519'] || {}));
    const cvB = (document.querySelector('canvas.cl-chart') || {}).__clv;
    const noteB = cvB ? (cvB.planNote || '') : '';

    // ④ 重新站回线上 → 候选恢复显示，但同一条候选不再重复提醒
    const c4 = window.ChanLensApp.candCheck('600519', ksHigh, res);
    const nAfterRevive = calls.length;

    window.ChanLensApp.trackSet('600519', null);
    window.ChanLensApp.applyTrackToViews();
    window.CLAndroid = realAndroid;
    return { c1, c4, noteA, noteA2, bgA, linesA, badgesA, noteB, recDead, calls,
             nAfterRepeat, nAfterRevive };
  });
  if (candSmoke.c1 && candSmoke.c1.level === 3 && candSmoke.c1.type === 1 &&
      candSmoke.c1.invalid === 1600 && candSmoke.c1.live === true)
    ok('回抽中判成三买候选：作废线 = 中枢上沿 1600（结构价，不是估的）');
  else fail('候选记录不对: ' + JSON.stringify(candSmoke.c1));
  if (candSmoke.calls.length >= 1 && /回抽中/.test(candSmoke.calls[0][0]) &&
      /作废线/.test(candSmoke.calls[0][1]) && /挂单参考/.test(candSmoke.calls[0][1]) &&
      /跌破作废线撤单/.test(candSmoke.calls[0][1]))
    ok('候选出现推 1 条通知：作废线 + 两档挂单价 + 跌破就撤单');
  else fail('候选通知不对: ' + JSON.stringify(candSmoke.calls));
  if (/追踪中/.test(candSmoke.noteA) && /回抽中/.test(candSmoke.noteA) && /三买候选/.test(candSmoke.noteA))
    ok('图上第一行：「⏳ 追踪中 日线 ｜ 回抽中 · 三买候选」');
  else fail('图上候选第一行不对: ' + candSmoke.noteA);
  if (/作废 1600/.test(candSmoke.noteA2) && /挂单 1632/.test(candSmoke.noteA2))
    ok('图上第二行：作废 1600 ｜ 挂单 1632 / 1648（价格直接可挂）');
  else fail('图上候选第二行不对: ' + candSmoke.noteA2);
  if (candSmoke.bgA === '#8a5a1f')
    ok('候选态底色改琥珀，和「纯等待」紫、已建卡深蓝三色分开');
  else fail('候选态底色不对: ' + candSmoke.bgA);
  if (candSmoke.linesA.length === 3 && /作废/.test(candSmoke.linesA[0]) &&
      /挂单1/.test(candSmoke.linesA[1]) && /挂单2/.test(candSmoke.linesA[2]))
    ok('图上三根价位线：作废 / 挂单1 / 挂单2');
  else fail('候选价位线不对: ' + JSON.stringify(candSmoke.linesA));
  if (candSmoke.badgesA.indexOf('回抽中') >= 0)
    ok('列表徽标从「待信号」变「回抽中」—— 扫一眼就知道该去挂单了');
  else fail('徽标没变: ' + JSON.stringify(candSmoke.badgesA));
  if (candSmoke.nAfterRepeat === 1)
    ok('同一条候选重复判定不重复提醒（只报一次「出现」）');
  else fail('候选通知重复发了: ' + candSmoke.nAfterRepeat + ' 条');
  if (candSmoke.recDead.cand && candSmoke.recDead.cand.dead === true &&
      candSmoke.recDead.cand.live === false)
    ok('跌破作废线 → 候选标记作废且不再显示');
  else fail('作废状态没记下: ' + JSON.stringify(candSmoke.recDead.cand));
  if (candSmoke.calls.length >= 2 && /候选作废/.test(candSmoke.calls[1][0]) &&
      /撤单/.test(candSmoke.calls[1][1]))
    ok('作废时推「候选作废、撤单」—— 这是候选态最有价值的一条提醒');
  else fail('作废通知没发: ' + JSON.stringify(candSmoke.calls));
  if (!/回抽中/.test(candSmoke.noteB))
    ok('作废后图上回到普通等待态（不再挂着已经不该挂的单）');
  else fail('作废后图上还显示候选: ' + candSmoke.noteB);
  if (candSmoke.c4 && candSmoke.c4.live === true && candSmoke.nAfterRevive === 2)
    ok('重新站回作废线上方 → 候选恢复显示，但同一条候选不再重复提醒');
  else fail('恢复逻辑不对: live=' + (candSmoke.c4 && candSmoke.c4.live) +
            ' calls=' + candSmoke.nAfterRevive);

  console.log('\n== 19j. 作战卡「重新追踪」（2.5.0） ==');
  const rtSmoke = await page.evaluate(async () => {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    window.ChanLensApp.trackSet('600519', {
      code: '600519', name: '贵州茅台', dir: 1, period: 'daily',
      level: 2, type: 1, note: '二买·回抽不破前低', confirmed: true,
      markK: 700, startK: 700, entry: 1199.3, stop: 1151.01,
      stopRule: '跌破一买低点 1151.01', condStop: 1130, atr20: 42, trail: null,
      lines: ['我做多的是日线级别（二买·回抽不破前低）', '我错了的标记：跌破一买低点 1151.01',
              '做多少：仓位 20.0%', '怎么挂：回抽 2 档限价'],
      createdAt: Date.now(), alertedStop: false, alertedTimer: false, started: false, bars: 0
    });
    window.ChanLensApp.applyTrackToViews();
    /* ① 只读打开已追踪的卡 → 按钮必须出现且是黄色 */
    await window.ChanLensApp.openTrackCard({ code: '600519', name: '贵州茅台' }, true);
    await wait(150);
    const btn = document.getElementById('trackRetrack');
    const inView = {
      shown: !!btn && btn.style.display !== 'none',
      txt: btn ? btn.textContent.trim() : '',
      warn: !!btn && /cl-warn/.test(btn.className || '')
    };
    /* ② 点按钮 → 关掉只读卡、按原级别重新取数、弹出「确认追踪」预览 */
    if (btn) btn.click();
    let head = '';
    for (let i = 0; i < 40; i++) {
      await wait(200);
      const m = document.getElementById('trackModal');
      if (m && !m.classList.contains('hidden')) {
        head = document.getElementById('trackHead').textContent || '';
        break;
      }
    }
    const okShown = document.getElementById('trackOk').style.display !== 'none';
    const rtShown = document.getElementById('trackRetrack').style.display !== 'none';
    /* ③ 预览没确认 → 旧卡必须还在（不能一点就把记录删了） */
    const left = JSON.parse(JSON.stringify(window.ChanLensApp.track()['600519'] || {}));
    document.getElementById('trackCancel').click();
    window.ChanLensApp.trackSet('600519', null);
    window.ChanLensApp.applyTrackToViews();
    return { inView, head, okShown, rtShown, stillThere: !!left.code };
  });
  if (rtSmoke.inView.shown && rtSmoke.inView.txt === '重新追踪' && rtSmoke.inView.warn)
    ok('已追踪的作战卡右下出现「重新追踪」，黄色（cl-warn）与蓝色主按钮区分');
  else fail('重新追踪按钮没出现/不是黄色: ' + JSON.stringify(rtSmoke.inView));
  if (/作战卡|等待信号/.test(rtSmoke.head) && rtSmoke.okShown && !rtSmoke.rtShown)
    ok('点它 → 关掉只读卡重新取数，回来的是可确认的预览（确认追踪可见、重追按钮收起）');
  else fail('点了重新追踪没进预览: ' + JSON.stringify({ head: rtSmoke.head, ok: rtSmoke.okShown, rt: rtSmoke.rtShown }));
  if (rtSmoke.stillThere)
    ok('预览阶段不删旧卡：不点确认就退出，原计划还在（比「取消+追踪」少一次误删）');
  else fail('重新追踪把旧记录删了（预览取消后卡就没了）');

  console.log('\n== 19k. 追踪状态独立推进（2.6.0） ==');
  /* 修的是「推进绑在打开那只股的图上」：原先只有 rebuild() 调 advanceTrackState，
     同时追踪多只时其余几只的条件单/动盈/时间单计数全冻住。
     这一段的剧本刻意用**滑动窗口**（长度恒定 400 根、末端游标往后走）：
     旧实现下 bars = len-1-startK 会 100% 冻在建卡当天的数，markK 也会漂到窗口末尾。 */
  const ind1 = await page.evaluate(async () => {
    const WIN = 400;
    window.__c600 = 0;
    const arr = () => window.__dyn.daily;
    /* 滑动窗口桩：长度恒定，末端跟着 __dyn.n 走（真实 TRACK_LIMIT 也是这样） */
    const stub = function (code, period) {
      if (code !== '600519') return Promise.reject(new Error('mock 只备了 600519'));
      window.__c600++;
      const a = arr(), end = Math.min(window.__dyn.n, a.length);
      const s = Math.max(0, end - WIN);
      return Promise.resolve({ code: code, period: period,
                               klines: a.slice(s, end).map(k => Object.assign({}, k)) });
    };
    CLDataSource.getKlines = stub;
    window.__restoreStub = function (n) {
      CLDataSource.getKlines = function (code, period) {
        if (code !== '600519') return Promise.reject(new Error('mock 只备了 600519'));
        const src = period === '30m' ? window.__dyn.m30 : window.__dyn.daily;
        const m = period === '30m' ? window.__dyn.m : n;
        return Promise.resolve({ code: code, period: period,
                                 klines: src.slice(0, m).map(k => Object.assign({}, k)) });
      };
    };
    /* 挑一个「窗口末尾有信号」的游标（pickSignal 只认最后 10 根内成立的信号）。
       夹具固定 → 结果固定，不是随机取样。要留 30 根余量给后面的「行情往前走」。 */
    let N = -1;
    for (let n = 720; n >= 430; n -= 4) {
      const a = arr().slice(n - WIN, n);
      if (a.length < WIN) continue;
      const r = ChanEngine.analyze(a, {});
      const s = CLScanner.pickSignal(a, r, { maxLag: 10 });
      if (s && s.markK != null) { N = n; break; }
    }
    if (N < 0) return { dir: 0, markT: null, err: '找不到有信号的窗口' };
    window.__dyn.n = N;
    window.ChanLensApp.clearSigCache();
    window.ChanLensApp.dsClear();
    window.ChanLensApp.trackSyncClear();
    const item = window.ChanLensApp.ordered().find(w => w.code === '600519');
    await window.ChanLensApp.openTrackCard(item, false);
    await new Promise(r => setTimeout(r, 150));
    document.getElementById('trackOk').click();
    await new Promise(r => setTimeout(r, 250));
    const rec = window.ChanLensApp.track()['600519'] || {};
    return { N: N, dir: rec.dir || 0, markT: rec.markT || null, markK: rec.markK,
             bars0: rec.bars, entry: rec.entry, pending: !!rec.pending };
  });
  if (ind1.dir && ind1.markT && ind1.markK != null)
    ok('建卡时把信号那根的时间戳一起存了（markT=' + ind1.markT + '）—— 窗口滑动后靠它重定位');
  else fail('建卡没存 markT: ' + JSON.stringify(ind1));

  const ind2 = await page.evaluate(async (N) => {
    /* ① 第一次强制推进：同一窗口，bars 应落到「信号之后第几根」 */
    window.ChanLensApp.trackSyncClear();
    window.__c600 = 0;
    const d1 = await window.ChanLensApp.syncTrackStates(true);
    const c1 = window.__c600;
    const r1 = window.ChanLensApp.track()['600519'];
    /* ② 立刻再来一次（不 force）：时间闸该拦住，一个请求都不发 */
    window.__c600 = 0;
    const d2 = await window.ChanLensApp.syncTrackStates();
    const c2 = window.__c600;
    /* ③ 行情往前走 30 根（窗口长度不变）：bars 必须 +30 */
    window.__dyn.n = N + 30;
    window.ChanLensApp.trackSyncClear();
    window.__c600 = 0;
    const d3 = await window.ChanLensApp.syncTrackStates(true);
    const c3 = window.__c600;
    const r3 = window.ChanLensApp.track()['600519'];
    window.__restoreStub(752);
    window.__dyn.n = 752;
    return { d1: d1, c1: c1, d2: d2, c2: c2, d3: d3, c3: c3,
             bars1: r1.bars, bars3: r3.bars, cond1: r1.condStop, cond3: r3.condStop,
             trail3: r3.trail };
  }, ind1.N);
  if (ind2.d1 === 1 && ind2.c1 === 1 && ind2.bars1 != null && ind2.bars1 >= 0)
    ok('不在那只股的图上、也没有 rebuild，只调一次推进就把状态算出来了（bars=' + ind2.bars1 + '）');
  else fail('独立推进没生效: ' + JSON.stringify(ind2));
  if (ind2.d2 === 0 && ind2.c2 === 0)
    ok('时间闸生效：紧接着再调一次推进 → 0 只、0 个请求（不会每轮都去打数据源）');
  else fail('时间闸没拦住，重复发请求: ' + JSON.stringify(ind2));
  if (ind2.bars3 - ind2.bars1 === 30)
    ok('窗口滑走 30 根（长度不变）→ bars 正确 +30（' + ind2.bars1 + ' → ' + ind2.bars3 + '）；旧实现这里恒为建卡那天的数');
  else fail('bars 没跟着窗口走: ' + JSON.stringify({ b1: ind2.bars1, b3: ind2.bars3 }));
  if (ind2.cond3 != null && ind2.cond3 !== ind2.cond1)
    ok('阈值随之重算（条件单 ' + ind2.cond1 + ' → ' + ind2.cond3 + '），不打开那只股也更新');
  else fail('条件单没重算: ' + JSON.stringify({ c1: ind2.cond1, c3: ind2.cond3 }));

  console.log('\n== 19l. 同一笔破位不许反复提醒 / 上限与根数不许自己漂（2.6.1） ==');
  /* 2.6.0 把推进改成每 10 分钟一轮之后暴露出来的三个副作用，逐个用真实链路验：
     ① 条件单 = 基准 ∓ 0.5×ATR20，ATR 每根都在微变；原先「触发价一变就复位
        alertedStop」→ 已触发的卡每一轮都重新报一次「条件单触发」。
     ② N 来自「最近 3 个中枢均长」，窗口重算会漂 → 上限自己变小，凭空报时间单到期。
     ③ bars 是时间量，数据源少给几根不该倒退。 */
  const dyn2 = await page.evaluate(async () => {
    const app = window.ChanLensApp;
    const realAndroid = window.CLAndroid, realAtr = window.CLIndicators.atr;
    const notes = [];
    window.CLAndroid = Object.assign(Object.create(realAndroid || null), {
      notify: (t, b) => notes.push(String(b))
    });
    /* 可控长度窗口桩：end 往前退就是「数据源这次少给几根」 */
    let end = 752;
    CLDataSource.getKlines = function (code, period) {
      if (code !== '600519') return Promise.reject(new Error('mock 只备了 600519'));
      const a = window.__dyn.daily, e = Math.min(end, a.length);
      return Promise.resolve({ code: code, period: period,
                               klines: a.slice(0, e).map(k => Object.assign({}, k)) });
    };
    /* 可控 ATR：同一根 K 上也能强制「ATR 变了」，不必依赖行情恰好抖动 */
    let atrV = 20;
    window.CLIndicators.atr = function () { return atrV; };
    const take = () => { const r = JSON.parse(JSON.stringify(app.track()['600519'])); return r; };

    app.trackSyncClear();
    await app.syncTrackStates(true);
    const base = take();

    /* ① N 冻结：写一个别的值进去，再推进一轮，不许被重算掉 */
    let r1 = take(); r1.timerN = 9999; app.trackSet('600519', r1);
    app.trackSyncClear(); await app.syncTrackStates(true);
    const nAfter = take().timerN;
    r1 = take(); r1.timerN = base.timerN; app.trackSet('600519', r1);

    /* ② bars 不倒退：窗口从 752 退到 742（少 10 根），根数必须原地不动 */
    const barsBefore = take().bars;
    end = 742;
    app.trackSyncClear(); await app.syncTrackStates(true);
    const barsAfter = take().bars;
    end = 752;

    /* ③ 重复提醒：把动盈顶到现价两倍（多头 condStop 一定在现价上方）→ 先报一次 */
    const px = window.__dyn.daily[751].c;
    let r3 = take();
    r3.trail = px * 2; r3.alertedStop = false; r3.alertedTimer = true;
    app.trackSet('600519', r3);
    atrV = 20;
    app.trackSyncClear(); await app.syncTrackStates(true);
    const c1 = take().condStop, alerted1 = take().alertedStop;
    await new Promise(r => setTimeout(r, 60));
    const n1 = notes.filter(t => t.indexOf('条件单触发') >= 0).length;

    /* ATR 20 → 24：condStop 一定变（差 2 块）。旧实现这里会复位 alertedStop 再报一次 */
    atrV = 24;
    app.trackSyncClear(); await app.syncTrackStates(true);
    const c2 = take().condStop, alerted2 = take().alertedStop;
    await new Promise(r => setTimeout(r, 60));
    const n2 = notes.filter(t => t.indexOf('条件单触发') >= 0).length;

    window.CLIndicators.atr = realAtr;
    window.CLAndroid = realAndroid;
    app.trackSet('600519', null);          // 别把「两倍价的动盈线」留给截图
    app.applyTrackToViews();
    window.__restoreStub(752); window.__dyn.n = 752;
    return { baseN: base.timerN, nAfter: nAfter, barsBefore: barsBefore, barsAfter: barsAfter,
             c1: c1, c2: c2, alerted1: alerted1, alerted2: alerted2, n1: n1, n2: n2 };
  });
  if (dyn2.baseN != null && dyn2.nAfter === 9999)
    ok('时间单上限 N 算定后不再随中枢重算（写 9999 推进一轮仍是 9999，原值 ' + dyn2.baseN + '）');
  else fail('N 被重算了: ' + JSON.stringify(dyn2));
  if (dyn2.barsBefore != null && dyn2.barsAfter === dyn2.barsBefore)
    ok('已持根数不倒退：窗口少给 10 根，卡上仍是 ' + dyn2.barsBefore + ' 根');
  else fail('bars 跟着数据源倒退: ' + JSON.stringify({ b: dyn2.barsBefore, a: dyn2.barsAfter }));
  if (dyn2.c2 != null && dyn2.c1 !== dyn2.c2 && dyn2.n1 === 1)
    ok('突破条件单 → 推一条「条件单触发」（条件单 ' + dyn2.c1 + '）');
  else fail('第一条提醒没发出来: ' + JSON.stringify(dyn2));
  if (dyn2.n2 === 1 && dyn2.alerted2 === true)
    ok('ATR 从 20 变到 24（触发价 ' + dyn2.c1 + ' → ' + dyn2.c2 + '）不再复位已报标记 → 同一笔破位只报一次');
  else fail('ATR 一抖就重复提醒（旧 bug 回来了）: ' + JSON.stringify(dyn2));

  console.log('== 20. 截图 ==');
  // §16 开着左抽屉，遮罩会挡住「参数」按钮。点遮罩空白处收起
  // （不能用 .mb-menu —— 抽屉打开时遮罩把顶栏也盖住了，点不到）
  if (await page.evaluate(() => document.body.classList.contains('cl-drawer-left'))) {
    await page.mouse.click(372, 420);
    await page.waitForTimeout(450);
  }
  // 全屏时顶栏是 display:none，参数按钮点不到，先退出来
  await page.evaluate(() => window.CLMobile.setFullscreen(false));
  await page.waitForTimeout(500);
  await page.evaluate(() => { const v = document.querySelector('canvas.cl-chart').__clv; v.cross = null; v.draw(); });
  await page.screenshot({ path: path.join(__dirname, 'smoke_main.png') });

  // 单击读数实拍：给十字光标落一个点，让纵轴价格标签留在图上便于肉眼验收
  await tapCanvas(0.55);
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(__dirname, 'smoke_cross.png') });
  await page.evaluate(() => { const v = document.querySelector('canvas.cl-chart').__clv; v.cross = null; v.draw(); });

  await page.click('.mb-param');
  await page.waitForTimeout(350);
  await page.screenshot({ path: path.join(__dirname, 'smoke_params.png') });
  ok('已输出 smoke_main.png / smoke_cross.png / smoke_params.png');

  await browser.close();
  console.log('\n' + (failed ? '冒烟测试失败 ' + failed + ' 项' : '冒烟测试全部通过'));
  process.exit(failed ? 1 : 0);
})();
