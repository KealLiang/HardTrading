/* ==========================================================================
 * measure_device.js —— 在真机 WebView 上量竖屏/横屏布局
 *
 * 背景：锁屏态 adb 强转屏幕不生效（mCurrentRotation 卡在 ROTATION_0），
 * 所以用 CDP 的 Emulation.setDeviceMetricsOverride 改视口，
 * CSS 的 @media (orientation: landscape) 会跟着视口宽高比走。
 *
 * 用法： node tools/measure_device.js [landscapeWidth landscapeHeight]
 * ========================================================================== */
const { execFileSync } = require('child_process');

const ADB = 'D:\\Coding\\apps\\Android\\Sdk\\platform-tools\\adb.exe';
const PKG = 'com.keal.chanlens';
const PORT = 9222;

const adb = (args) => execFileSync(ADB, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });

function setupForward() {
  const pid = String(adb(['shell', 'pidof', PKG])).trim();
  if (!pid) throw new Error('App 没在运行（adb shell pidof 为空）');
  try { adb(['forward', '--remove', `tcp:${PORT}`]); } catch (e) { /* 没建过 */ }
  adb(['forward', `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid}`]);
  return pid;
}

const MEASURE = `(() => {
  const H = el => (el ? Math.round(el.getBoundingClientRect().height) : 0);
  const vh = window.innerHeight, vw = window.innerWidth;
  const q = s => document.querySelector(s);
  const bar = q('.app-bar'), head = q('.cl-head'), status = q('.cl-status');
  const stage = q('#stage'), canvas = q('canvas.cl-chart');
  const headKids = head ? [...head.children].filter(c => c.getBoundingClientRect().height > 0)
    .map(c => (c.className || '?') + ':' + Math.round(c.getBoundingClientRect().height)) : [];
  return {
    orientation: matchMedia('(orientation: landscape)').matches ? 'landscape' : 'portrait',
    viewport: vw + 'x' + vh,
    barH: H(bar), headH: H(head), statusH: H(status),
    stageH: H(stage), canvasH: H(canvas),
    canvasW: canvas ? Math.round(canvas.clientWidth) : 0,
    barWrapped: bar ? bar.scrollHeight > bar.clientHeight + 1 : null,
    headRows: new Set([...document.querySelectorAll('.cl-tab')].map(t => t.offsetTop)).size,
    landscapeCss: [...document.styleSheets].some(s => { try {
      return [...s.cssRules].some(r => r.conditionText && /landscape/.test(r.conditionText));
    } catch (e) { return false; } }),
    headKids
  };
})()`;

(async () => {
  const pid = setupForward();
  const ts = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
  const page = ts.find(t => /index\.html/.test(t.url)) || ts.find(t => t.type === 'page') || ts[0];
  if (!page) throw new Error('没找到可调试的页面');
  console.log('pid=' + pid + '  page=' + page.url);

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  let seq = 0;
  const pending = new Map();
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
  };
  const ready = new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  await ready;
  const call = (method, params) => new Promise((res, rej) => {
    const id = ++seq;
    pending.set(id, (m) => m.error ? rej(new Error(JSON.stringify(m.error))) : res(m.result));
    ws.send(JSON.stringify({ id, method, params: params || {} }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); rej(new Error(method + ' 超时')); } }, 15000);
  });
  const evalJs = async (expression) => {
    const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('页面异常: ' + JSON.stringify(r.exceptionDetails));
    return r.result.value;
  };

  const report = (label, r) => {
    const used = r.barH + r.headH + r.statusH;
    const H = Number(r.viewport.split('x')[1]);
    console.log('\n=== ' + label + '  ' + r.viewport + '  (CSS 判定: ' + r.orientation + ') ===');
    console.log('  顶栏 .app-bar     ' + r.barH + 'px' + (r.barWrapped ? '  ! 换行了' : ''));
    console.log('  面板头 .cl-head   ' + r.headH + 'px  [' + r.headKids.join(', ') + ']' +
      (r.headRows > 1 ? '  ! 周期标签占 ' + r.headRows + ' 行' : ''));
    console.log('  底部 .cl-status   ' + r.statusH + 'px');
    console.log('  ------------------------------');
    console.log('  控制区合计        ' + used + 'px  (' + Math.round(used / H * 100) + '% 屏高)');
    console.log('  图表 canvas       ' + r.canvasH + 'px  (宽 ' + r.canvasW + ')');
    console.log('  图表占屏高        ' + Math.round(r.canvasH / H * 100) + '%');
    console.log('  landscape CSS 已加载: ' + r.landscapeCss);
  };

  // 1) 真实竖屏（不覆盖）
  report('真机·竖屏（原始）', await evalJs(MEASURE));

  // 2) 覆盖成横屏视口
  const lw = Number(process.argv[2] || 890), lh = Number(process.argv[3] || 400);
  await call('Emulation.setDeviceMetricsOverride', {
    width: lw, height: lh, deviceScaleFactor: 3, mobile: true,
    screenOrientation: { type: 'landscapePrimary', angle: 90 }
  });
  await new Promise(r => setTimeout(r, 800));
  report('真机·横屏（覆盖 ' + lw + 'x' + lh + '）', await evalJs(MEASURE));

  // 3) 还原
  await call('Emulation.clearDeviceMetricsOverride', {});
  await new Promise(r => setTimeout(r, 500));
  report('真机·竖屏（还原后）', await evalJs(MEASURE));

  ws.close();
})().catch(e => { console.error('失败: ' + e.message); process.exit(1); });
