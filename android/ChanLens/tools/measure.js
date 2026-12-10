/* ==========================================================================
 * measure.js —— 量手机端各区块的实际高度，看竖向空间被谁吃掉了
 *
 * 用法：
 *   node tools/measure.js                 # 默认测竖屏 417x928（小米14）
 *   node tools/measure.js 928x417         # 横屏
 *   node tools/measure.js 928x417 360x780 # 多组对比
 *
 * 只读，不改任何文件。改布局前先跑它，改完再跑一次对比。
 * ========================================================================== */
const fs = require('fs');
const path = require('path');
const { chromium } = require('C:/Users/KealLiang/.workbuddy/binaries/node/workspace/node_modules/playwright');

const ASSETS = path.join(__dirname, '..', 'app', 'src', 'main', 'assets');
const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

function parseSize(s) {
  const m = /^(\d+)x(\d+)$/.exec(s || '');
  return m ? { width: +m[1], height: +m[2] } : null;
}

/* 内置一小段离线行情，够渲染出图就行。
 * 必须走 addInitScript 的参数注入：页面脚本一执行就会发请求，
 * 事后再 page.evaluate 补数据已经来不及了（会拿到 undefined 而报错，
 * 直接污染状态栏、把错误信息堆成好几行，测出来的高度全废）。 */
const MOCKS = (() => {
  const out = [];
  let p = 100;
  for (let i = 0; i < 260; i++) {
    const d = new Date(Date.UTC(2024, 0, 2) + i * 86400000);
    const ymd = d.toISOString().slice(0, 10);
    const o = p, c = p * (1 + (Math.sin(i / 7) * 0.02 + Math.cos(i / 3) * 0.01));
    const h = Math.max(o, c) * 1.012, l = Math.min(o, c) * 0.988;
    const v = 50000 + (i % 13) * 4000;
    out.push([ymd, o.toFixed(2), c.toFixed(2), h.toFixed(2), l.toFixed(2), v, 0, 0, 0, 0, 0].join(','));
    p = c;
  }
  return {
    kline: JSON.stringify({ data: { code: '600519', name: '贵州茅台', klines: out } }),
    quote: JSON.stringify({ data: { f43: 1485.6, f57: '600519', f58: '贵州茅台', f170: 1.2 } }),
    suggest: JSON.stringify({ QuotationCodeTable: { Data: [] } })
  };
})();

async function measure(browser, size, label) {
  const ctx = await browser.newContext({
    viewport: size, deviceScaleFactor: 2, isMobile: true, hasTouch: true
  });
  const page = await ctx.newPage();

  await page.addInitScript(k => {
    window.__kline = k;
    window.__calls = [];
    function b64(s) { return btoa(unescape(encodeURIComponent(s))); }
    window.CLAndroid = {
      httpGet(payload, cbId) {
        const url = (JSON.parse(payload).url) || '';
        window.__calls.push(url);
        let body = null;
        if (url.includes('push2his.eastmoney.com')) body = window.__kline;
        else if (url.includes('push2.eastmoney.com')) {
          body = JSON.stringify({ data: { f43: 1485.6, f57: '600519', f58: '贵州茅台', f170: 1.2 } });
        } else if (url.includes('searchapi.eastmoney.com')) {
          body = JSON.stringify({ QuotationCodeTable: { Data: [] } });
        }
        setTimeout(() => window.CLNative.resolve(cbId, body ? 200 : 0, b64(body || '')), 5);
      },
      storeGet(payload, cbId) {
        const p = JSON.parse(payload);
        const wl = JSON.stringify([{ code: '600519', name: '贵州茅台' }]);
        const store = { 'chanlens.watchlist.v1': wl };
        const out = {};
        (p.keys || Object.keys(store)).forEach(k => { if (store[k] != null) out[k] = store[k]; });
        setTimeout(() => window.CLNative.resolve(cbId, 200, b64(JSON.stringify(out))), 5);
      },
      storeSet() {}, saveFile() {}, setBackIntercepted() {}, setLastCode() {},
      log(m) { window.__calls.push('LOG ' + m); }, toast() {}
    };
  }, MOCKS.kline);

  await page.goto('file:///' + path.join(ASSETS, 'index.html').replace(/\\/g, '/'));
  await page.waitForTimeout(1500);

  const SNAPSHOT = () => {
    const H = el => (el ? Math.round(el.getBoundingClientRect().height) : 0);
    const vh = window.innerHeight, vw = window.innerWidth;
    const q = s => document.querySelector(s);
    const bar = q('.app-bar'), head = q('.cl-head'), status = q('.cl-status');
    const stage = q('#stage'), canvas = q('canvas.cl-chart');
    const headKids = head ? [...head.children].filter(c => c.getBoundingClientRect().height > 0)
      .map(c => (c.className || '?') + ':' + Math.round(c.getBoundingClientRect().height)) : [];
    return {
      viewport: vw + 'x' + vh,
      barH: H(bar), headH: H(head), statusH: H(status),
      stageH: H(stage), canvasH: H(canvas),
      canvasW: canvas ? Math.round(canvas.clientWidth) : 0,
      headRows: new Set([...document.querySelectorAll('.cl-tab')].map(t => t.offsetTop)).size,
      barWrapped: bar ? bar.scrollHeight > bar.clientHeight + 1 : null,
      headWrapped: head ? head.scrollHeight > head.clientHeight + 1 : null,
      statusLines: status ? Math.round(H(status) / (parseFloat(getComputedStyle(status).lineHeight) || 18)) : 0,
      headKids,
      chain: ['.app-body', '#stage', '.cl-root', '.cl-panel', '.cl-head', '.cl-body',
        '.cl-main', '.cl-status', 'canvas.cl-chart']
        .map(s => {
          const el = q(s);
          if (!el) return s + '=—';
          const cs = getComputedStyle(el);
          return s + ' h=' + Math.round(el.getBoundingClientRect().height) +
            ' clip=' + Math.round(el.clientHeight) +
            ' scroll=' + el.scrollHeight +
            ' flex=' + cs.flexGrow + '/' + cs.flexShrink + '/' + cs.flexBasis +
            ' ovf=' + cs.overflowY;
        }),
      rects: [bar, head, canvas, status].map(el => {
        if (!el) return null;
        const b = el.getBoundingClientRect();
        return { cls: el.className || el.id, top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height) };
      }).filter(Boolean)
    };
  };

  const report = async (tag, shotTag) => {
    const r = await page.evaluate(SNAPSHOT);
    const used = r.barH + r.headH + r.statusH;
    const vh = +r.viewport.split('x')[1];
    console.log('=== ' + tag + '  ' + r.viewport + ' ===');
    console.log('  顶栏 .app-bar     ' + r.barH + 'px' + (r.barWrapped ? '  ! 换行了' : ''));
    console.log('  面板头 .cl-head   ' + r.headH + 'px  [' + r.headKids.join(', ') + ']' +
      (r.headRows > 1 ? '  ! 周期标签占了 ' + r.headRows + ' 行' : ''));
    console.log('  底部 .cl-status   ' + r.statusH + 'px  (~' + r.statusLines + ' 行)');
    console.log('  ------------------------------');
    console.log('  控制区合计        ' + used + 'px  (' + Math.round(used / vh * 100) + '% 的屏高)');
    console.log('  图表 canvas       ' + r.canvasH + 'px  (宽 ' + r.canvasW + ')');
    console.log('  图表占可用空间    ' + Math.round(r.canvasH / vh * 100) + '%');
    const priceArea = Math.round((r.canvasH - 32) * (1 - 0.16 - 0.18));
    console.log('  其中价格区间约    ' + priceArea + 'px');
    if (process.env.CL_CHAIN) {
      console.log('  ---- 高度链 ----');
      r.chain.forEach(l => console.log('    ' + l));
    }
    if (process.env.CL_SHOT && shotTag) {
      const out = path.join(__dirname, process.env.CL_SHOT + '_' + shotTag + '.png');
      await page.screenshot({ path: out });
      console.log('  截图 -> ' + path.basename(out));
    }
    return r;
  };

  // 先量默认状态（竖屏默认非全屏、横屏默认全屏，见 fullscreen.js 的策略）
  const base = await report(label + '·默认', label + '_default');

  // 再翻一次全屏开关量对照 —— 两种状态的高度差正是「全屏」这个功能的价值
  const fs = await page.evaluate(() => !!(window.CLMobile && CLMobile.isFullscreen()));
  if (process.env.CL_NOFS !== '1') {
    await page.evaluate(v => window.CLMobile && CLMobile.setFullscreen(v), !fs);
    await page.waitForTimeout(700);
    const alt = await report(label + (fs ? '·退出全屏' : '·全屏'), label + (fs ? 'normal' : 'full'));
    console.log('  >> 全屏开关带来 ' + Math.abs(alt.canvasH - base.canvasH) + 'px 的画布高度差');
    await page.evaluate(v => window.CLMobile && CLMobile.setFullscreen(v), fs);   // 还原
    await page.waitForTimeout(400);
  }
  await ctx.close();
}

(async () => {
  const args = process.argv.slice(2);
  const sizes = args.length ? args.map(parseSize).filter(Boolean)
    : [{ width: 417, height: 928 }];
  const browser = await chromium.launch(fs.existsSync(CHROME) ? { executablePath: CHROME } : {});
  for (const s of sizes) {
    await measure(browser, s, s.width > s.height ? '横屏' : '竖屏');
  }
  await browser.close();
})();
