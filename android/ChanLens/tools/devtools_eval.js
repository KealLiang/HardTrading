/* ==========================================================================
 * devtools_eval.js —— 在真机 WebView 里执行 JS / 取 DOM（不依赖桌面 Chrome）
 *
 * 原理：App 里 setWebContentsDebuggingEnabled(true) 之后，WebView 会开一个
 * abstract socket `webview_devtools_remote_<pid>`，adb forward 到本地一个端口
 * 就能走 Chrome DevTools Protocol。
 *
 * 用法：
 *   node tools/devtools_eval.js fwd                 # 建立 adb forward，打印端口
 *   node tools/devtools_eval.js "<js 表达式>"        # 求值并打印结果
 *   node tools/devtools_eval.js --file x.js         # 执行一个 js 文件
 *   node tools/devtools_eval.js --targets           # 列出可调试的页面
 *   node tools/devtools_eval.js --cdp <Method> '<params json>'
 *                                                   # 直接发一条 CDP 命令
 *   node tools/devtools_eval.js --debug-on          # 打开 App 的调试开关并重启 App
 *   node tools/devtools_eval.js --debug-off         # 关掉（调试完记得关）
 *
 * release 包默认**不允许**被调试（安全考虑），第一次用之前先跑 --debug-on；
 * 开关记在 SharedPreferences 里，开一次一直有效。
 *
 * 例：
 *   node tools/devtools_eval.js "document.querySelectorAll('#watchlist li').length"
 *   node tools/devtools_eval.js "CLMobile.getMark()"
 *   # 真机上模拟横屏视口（默认关屏时转不动屏幕，用这个代替）
 *   node tools/devtools_eval.js --cdp Emulation.setDeviceMetricsOverride \
 *        '{"width":900,"height":400,"deviceScaleFactor":2,"mobile":true}'
 *   node tools/devtools_eval.js --cdp Emulation.clearDeviceMetricsOverride '{}'
 * ========================================================================== */
const { execFileSync } = require('child_process');
const path = require('path');

const ADB = 'D:\\Coding\\apps\\Android\\Sdk\\platform-tools\\adb.exe';
const PKG = 'com.keal.chanlens';
const PORT = 9222;

const DEBUG_ACTION = 'com.keal.chanlens.DEBUG_CDP';

function adb(args, opts) {
  return execFileSync(ADB, args, Object.assign({ encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }, opts || {}));
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 试着连一次：pidof -> forward -> /json。连不上就返回 false，不抛错。 */
async function tryConnect() {
  try {
    const pid = String(adb(['shell', 'pidof', PKG])).trim();
    if (!pid) return false;
    try { adb(['forward', '--remove', `tcp:${PORT}`]); } catch (e) { /* 没建过 */ }
    adb(['forward', `tcp:${PORT}`, `localabstract:webview_devtools_remote_${pid}`]);
    const r = await fetch(`http://127.0.0.1:${PORT}/json`);
    return (await r.json()).length > 0;
  } catch (e) {
    return false;
  }
}

/**
 * 打开/关闭 App 里的 WebView 调试开关（release 包默认关）。
 *
 * 开关存在 SharedPreferences 里，改完必须重启 App 才能生效，
 * 而冷启动到 WebView 把 devtools socket 建起来要好几秒（实测能到 6s 以上），
 * 固定 sleep 不够稳，所以轮询等待。
 */
async function debugSwitch(on) {
  // 显式指定 component：Android 8+ 静态注册的 receiver 收不到隐式广播
  adb(['shell', 'am', 'broadcast', '-n', `${PKG}/.DebugReceiver`,
    '-a', DEBUG_ACTION, '--ez', 'enable', on ? 'true' : 'false']);
  console.log(`已${on ? '开启' : '关闭'}调试开关，重启 App ...`);
  try { adb(['shell', 'am', 'force-stop', PKG]); } catch (e) { /* 没在跑 */ }
  await sleep(1000);
  try { adb(['shell', 'input', 'keyevent', '224']); } catch (e) { /* 唤醒，失败无所谓 */ }
  await sleep(800);
  adb(['shell', 'am', 'start', '-n', `${PKG}/.MainActivity`]);

  if (!on) { console.log('调试口已关闭（下次启动生效）'); return; }

  for (let i = 0; i < 25; i++) {
    await sleep(1000);
    if (await tryConnect()) {
      console.log(`App 已就绪（等了 ${i + 1}s），现在可以调试了`);
      return;
    }
  }
  console.log('等了 25s 还是连不上。检查：手机是否解锁、App 是否在前台、USB 调试是否连着');
}

function setupForward() {
  const pid = String(adb(['shell', 'pidof', PKG])).trim();
  if (!pid) throw new Error('App 没在运行（adb shell pidof 为空）');
  const socket = `webview_devtools_remote_${pid}`;
  try { adb(['forward', '--remove', `tcp:${PORT}`]); } catch (e) { /* 没建过 */ }
  const out = String(adb(['forward', `tcp:${PORT}`, `localabstract:${socket}`])).trim();
  return { pid, socket, out };
}

async function targets() {
  let r;
  try {
    r = await fetch(`http://127.0.0.1:${PORT}/json`);
  } catch (e) {
    // App 在跑但连不上 == 调试口没开（release 包默认关）
    throw new Error(
      `连不上 WebView 的调试口（${e.message}）。\n` +
      `  release 包默认不允许被调试，先跑一次：\n` +
      `    node ${path.basename(process.argv[1])} --debug-on`
    );
  }
  return await r.json();
}

/** 用 Node 内置 WebSocket（Node 21+ 自带全局 WebSocket）连 CDP */
function send(wsUrl, method, params, timeoutMs) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => { try { ws.close(); } catch (e) {} reject(new Error('CDP 超时')); }, timeoutMs || 15000);
    ws.onopen = () => { ws.send(JSON.stringify({ id: 1, method, params: params || {} })); };
    ws.onmessage = (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch (e) { return; }
      if (msg.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (msg.error) return reject(new Error(JSON.stringify(msg.error)));
      resolve(msg.result);
    };
    ws.onerror = (e) => { clearTimeout(timer); reject(new Error('WebSocket 错误: ' + (e.message || e.type))); };
  });
}

function evaluate(wsUrl, expression, timeoutMs) {
  return send(wsUrl, 'Runtime.evaluate', {
    expression,
    returnByValue: true,
    awaitPromise: true,
    userGesture: true
  }, timeoutMs).then((r) => {
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('页面异常: ' + ((d.exception && d.exception.description) || d.text));
    }
    return r.result && 'value' in r.result ? r.result.value : r.result;
  });
}

(async () => {
  const argv = process.argv.slice(2);

  // 这两个要在 setupForward 之前处理：App 可能正因调试口关着而连不上
  if (argv[0] === '--debug-on') { debugSwitch(true); return; }
  if (argv[0] === '--debug-off') { debugSwitch(false); return; }

  if (argv[0] === 'fwd') {
    const f = setupForward();
    console.log(`pid=${f.pid}  socket=${f.socket}  -> http://127.0.0.1:${PORT}`);
    const ts = await targets();
    ts.forEach(t => console.log(`  [${t.type}] ${t.title}  ${t.url}`));
    return;
  }

  const f = setupForward();

  if (argv[0] === '--targets') {
    console.log(`forward -> ${f.socket}`);
    (await targets()).forEach(t => console.log(`  [${t.type}] ${t.title}\n      ${t.url}\n      ${t.webSocketDebuggerUrl}`));
    return;
  }

  const ts = await targets();
  const page = ts.find(t => /index\.html/.test(t.url)) || ts.find(t => t.type === 'page') || ts[0];
  if (!page) throw new Error('没找到可调试的页面');

  // 真机上点一下。坐标是 **CSS 视口坐标**（和 getBoundingClientRect 同一套），
  // 不用自己乘 devicePixelRatio；也不用管屏幕有没有锁 —— adb input tap 在锁屏
  // 界面会被吃掉，而 CDP 注入的是直接给 WebView 的触摸事件。
  //   --tap <x> <y> [holdMs]      holdMs > 420 就是长按
  if (argv[0] === '--tap') {
    const x = Number(argv[1]), y = Number(argv[2]);
    const hold = Number(argv[3] || 80);
    if (!isFinite(x) || !isFinite(y)) throw new Error('用法: --tap <x> <y> [holdMs]');
    const pt = [{ x: x, y: y, radiusX: 12, radiusY: 12, force: 1 }];
    await send(page.webSocketDebuggerUrl, 'Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pt });
    await new Promise(r => setTimeout(r, hold));
    await send(page.webSocketDebuggerUrl, 'Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    console.log(`tap(${x}, ${y}) hold=${hold}ms -> ok`);
    return;
  }

  if (argv[0] === '--cdp') {
    const method = argv[1];
    if (!method) throw new Error('用法: --cdp <CDP 方法名> \'<params json>\'');
    let params = {};
    if (argv[2]) { try { params = JSON.parse(argv[2]); } catch (e) { throw new Error('params 不是合法 JSON: ' + argv[2]); } }
    const r = await send(page.webSocketDebuggerUrl, method, params);
    console.log(method + ' -> ' + JSON.stringify(r));
    return;
  }

  let expression;
  if (argv[0] === '--file') {
    expression = require('fs').readFileSync(argv[1], 'utf8');
  } else {
    expression = argv.join(' ');
  }
  if (!expression) throw new Error('没有给要执行的表达式');

  const val = await evaluate(page.webSocketDebuggerUrl, expression);
  console.log(typeof val === 'string' ? val : JSON.stringify(val, null, 2));
})().catch(e => { console.error('失败: ' + e.message); process.exit(1); });
