/**
 * 生成 tools/preview.html —— 一个可以直接用浏览器打开、带真实数据的交互预览。
 *
 * 用途：不用装 Android Studio、不用连手机，先看手机版长什么样、好不好用。
 * 原理：把 index.html 的引用路径改成指向 assets，再在最前面注入一个
 *      模拟原生桥（喂真实茅台日线），bridge.js 就会以为自己在安卓里。
 *
 * 用法： node tools/make_preview.js
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const ASSETS = path.join(ROOT, 'app', 'src', 'main', 'assets');
const FIXTURE_DIR = 'D:/Trading/plugins/chanlens/tools/testdata';

const STOCKS = [
  { code: '600519', name: '贵州茅台', fixture: '600519_daily.json' },
  { code: '000001', name: '平安银行', fixture: '000001_daily.json' },
  { code: '300750', name: '宁德时代', fixture: '300750_daily.json' }
];

function loadKlines(file) {
  const fx = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, file), 'utf8'));
  return fx.klines.map(k =>
    [k.t, k.o, k.c, k.h, k.l, k.v, k.a, 0, k.pct, 0, k.turn].join(',')
  );
}

const payload = {};
STOCKS.forEach(s => { payload[s.code] = { name: s.name, klines: loadKlines(s.fixture) }; });

// 搜索建议：固定给几只，够演示联想功能
const SUGGEST = STOCKS.concat([{ code: '601318', name: '中国平安' }])
  .map(s => ({ Code: s.code, Name: s.name, MktNum: s.code[0] === '6' ? '1' : '0', SecurityTypeName: '沪A' }));

const mockScript = `
<script>
/* 模拟安卓原生桥：让 bridge.js 以为身处安卓，同时喂真实行情数据。
   这是预览专用的一次性替身，真实 App 里由 JsBridge.kt 实现同名接口。 */
(function () {
  var KLINES = ${JSON.stringify(payload)};
  var SUGGEST = ${JSON.stringify({ QuotationCodeTable: { Data: SUGGEST } })};
  var SEED = ${JSON.stringify({ 'chanlens.watchlist.v1': JSON.stringify(STOCKS.map(s => ({ code: s.code, name: s.name }))) })};

  var store = Object.assign({}, SEED);
  var pending = {};
  function b64u(s) { return btoa(unescape(encodeURIComponent(s))); }
  function fmt(code) { return (code || '').replace(/^(sh|sz|bj)/i, ''); }

  window.CLAndroid = {
    httpGet: function (payloadStr, cbId) {
      var url = (JSON.parse(payloadStr).url) || '';
      var body = null;
      if (url.indexOf('push2his.eastmoney.com') >= 0) {
        var m = /secid=[01]\\.(\\d{6})/.exec(url);
        var code = m ? m[1] : '600519';
        var d = KLINES[code] || KLINES['600519'];
        body = { data: { name: d.name, code: code, klines: d.klines } };
      } else if (url.indexOf('searchapi.eastmoney.com') >= 0) {
        body = SUGGEST;
      } else if (url.indexOf('push2.eastmoney.com') >= 0) {
        var m2 = /secid=[01]\\.(\\d{6})/.exec(url);
        var c2 = m2 ? m2[1] : '600519';
        var d2 = KLINES[c2] || KLINES['600519'];
        body = { data: { f43: 1485.64, f57: c2, f58: d2.name, f170: 1.2 } };
      }
      if (!body) { window.CLNative.resolve(cbId, 0, b64u('预览未mock该接口')); return; }
      var msg = JSON.stringify(body);
      setTimeout(function () { window.CLNative.resolve(cbId, 200, b64u(msg)); }, 60);
    },
    storeGet: function (payloadStr, cbId) {
      var keys = JSON.parse(payloadStr).keys, out = {};
      var list = keys || Object.keys(store);
      list.forEach(function (k) { if (store[k] != null) out[k] = store[k]; });
      setTimeout(function () { window.CLNative.resolve(cbId, 200, b64u(JSON.stringify(out))); }, 10);
    },
    storeSet: function (payloadStr) {
      var p = JSON.parse(payloadStr);
      Object.keys(p.patch || {}).forEach(function (k) { store[k] = p.patch[k]; });
    },
    saveFile: function (n, b) { console.log('【原生】保存文件 ' + n + '，' + b.length + ' 字符'); },
    setBackIntercepted: function () {},
    setLastCode: function (c) { console.log('【原生】记住标的 ' + c); },
    log: function (m) { console.log('[原生] ' + m); },
    toast: function (m) { console.log('[原生提示] ' + m); }
  };

  /* 预览页面顶部加一条说明，避免误以为是真机界面 */
  document.addEventListener('DOMContentLoaded', function () {
    var bar = document.createElement('div');
    bar.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:99999;' +
      'background:#0f6e56;color:#fff;font:12px system-ui;padding:6px 10px;text-align:center';
    bar.textContent = '浏览器预览版 · 数据为离线快照（茅台/平安银行/宁德时代日线），非实时行情';
    document.body.appendChild(bar);
  });
})();
</script>
`;

let html = fs.readFileSync(path.join(ASSETS, 'index.html'), 'utf8');

html = html
  .replace('<title>缠论透镜</title>', '<title>缠论透镜 · 浏览器预览</title>')
  .replace(
    /<meta name="viewport"[^>]*>/,
    '<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">'
  )
  // 模拟原生桥必须排在最前，早于 bridge.js
  .replace('<script src=', mockScript + '<script src=');

// 把 CSS / JS 全部内联，做成一个自包含单文件：
// 这样无论从哪个目录打开、甚至直接发给别人，都不会因为相对路径失效。
function readAsset(rel) {
  return fs.readFileSync(path.join(ASSETS, rel), 'utf8');
}

html = html
  .replace(/<link[^>]*href="([^"]+\.css)"[^>]*>/g, function (m, href) {
    return '<style>\n/* ===== ' + href + ' ===== */\n' + readAsset(href) + '\n</style>';
  })
  .replace(/<script src="([^"]+)"><\/script>/g, function (m, src) {
    // 内联时要挡住 JS 里可能出现的 </script> 字面量
    var js = readAsset(src).replace(/<\/script/gi, '<\\/script');
    return '<script>\n/* ===== ' + src + ' ===== */\n' + js + '\n</script>';
  });

const out = path.join(__dirname, 'preview.html');
fs.writeFileSync(out, html, 'utf8');

const leftover = /(src|href)="(?!data:|https?:)[^"]+"/.test(html);
console.log('已生成 ' + out);
console.log('  内联行情: ' + STOCKS.map(s => s.name + '(' + s.code + ')').join(' / '));
console.log('  大小: ' + Math.round(fs.statSync(out).size / 1024) + ' KB（自包含单文件）');
console.log('  外部引用残留: ' + (leftover ? '有，请检查' : '无'));
console.log('\n直接双击打开即可；F12 → 切设备模拟 → 选 iPhone/Pixel 视口看手机效果。');
