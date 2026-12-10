/* ==========================================================================
 * bridge.js —— 运行时垫片：让原本为 Chrome 扩展写的页面跑在安卓 WebView 里
 *
 * 必须最先加载。它做三件事：
 *   1. 接管 window.fetch：跨域行情请求交给原生 OkHttp，绕开 CORS
 *   2. 伪造 window.chrome.storage / chrome.runtime：替换掉扩展才有的 API
 *   3. 暴露 CLNative 作为原生回传 JS 的统一入口
 *
 * 关键点：core/chan.js、chart/renderer.js、ui/panel.js、app/app.js
 * 全部一行未改。适配只发生在这个垫片里。
 * ========================================================================== */
(function () {
  'use strict';

  var HAS_NATIVE = typeof window.CLAndroid !== 'undefined';

  /* ---------------------------------------------------- 原生回调分发 */
  var pending = {};
  var seq = 0;

  function b64ToUtf8(b64) {
    if (!b64) return '';
    var bin = atob(b64);
    var bytes = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    try {
      return new TextDecoder('utf-8').decode(bytes);
    } catch (e) {
      return bin; // 极老 WebView 无 TextDecoder 时的兜底
    }
  }

  window.CLNative = {
    /** 由 Kotlin 通过 evaluateJavascript 调用 */
    resolve: function (cbId, status, b64Body) {
      var fn = pending[cbId];
      if (!fn) return;
      delete pending[cbId];
      fn(status, b64ToUtf8(b64Body));
    },

    /** JS -> 原生 的统一异步调用 */
    call: function (method, payload, cb) {
      var id = 'c' + (++seq);
      pending[id] = cb;
      try {
        window.CLAndroid[method](payload, id);
      } catch (e) {
        delete pending[id];
        cb && cb(0, String(e && e.message || e));
      }
    }
  };

  /* ---------------------------------------------------- 日志（进 Logcat） */
  var _log = console.log.bind(console);
  function bridgeLog() {
    var msg = Array.prototype.map.call(arguments, String).join(' ');
    _log(msg);
    if (HAS_NATIVE) {
      try { window.CLAndroid.log(msg); } catch (e) { /* 忽略 */ }
    }
  }
  window.CLLog = bridgeLog;

  window.addEventListener('error', function (e) {
    bridgeLog('[error] ' + (e.message || '') + ' @' + (e.filename || '') + ':' + (e.lineno || 0));
  });
  window.addEventListener('unhandledrejection', function (e) {
    bridgeLog('[unhandled] ' + (e.reason && e.reason.message || e.reason));
  });

  /* ---------------------------------------------------- 网络：接管 fetch */
  var nativeFetch = window.fetch ? window.fetch.bind(window) : null;

  window.fetch = function (input, init) {
    var url = (typeof input === 'string') ? input : (input && input.url);
    var isRemote = /^https?:\/\//i.test(url || '');

    // 非跨域、或没有原生桥（例如在桌面浏览器里预览）时，走原生 fetch
    if (!isRemote || !HAS_NATIVE) {
      if (nativeFetch) return nativeFetch(input, init);
      return Promise.reject(new Error('无可用网络通道: ' + url));
    }

    var headers = {};
    try {
      var h = init && init.headers;
      if (h) {
        if (typeof Headers !== 'undefined' && h instanceof Headers) {
          h.forEach(function (v, k) { headers[k] = v; });
        } else if (Array.isArray(h)) {
          h.forEach(function (p) { headers[p[0]] = p[1]; });
        } else {
          Object.keys(h).forEach(function (k) { headers[k] = h[k]; });
        }
      }
    } catch (e) { /* headers 解析失败就当没有 */ }

    return new Promise(function (resolve, reject) {
      CLNative.call('httpGet', JSON.stringify({ url: url, headers: headers }),
        function (status, body) {
          if (!status || status < 200 || status > 599) {
            reject(new Error('网络失败(' + status + '): ' + String(body || '').slice(0, 120)));
            return;
          }
          try {
            resolve(new Response(body, {
              status: status,
              statusText: String(status),
              headers: { 'Content-Type': 'application/json; charset=utf-8' }
            }));
          } catch (e) {
            reject(e);
          }
        });
    });
  };

  /* ---------------------------------------------------- chrome.* 垫片 */
  function makeArea(ns) {
    return {
      get: function (keys, cb) {
        var list = null;
        if (keys != null) {
          list = Array.isArray(keys) ? keys
            : (typeof keys === 'string' ? [keys] : Object.keys(keys));
        }
        if (!HAS_NATIVE) { cb && cb({}); return; }
        CLNative.call('storeGet', JSON.stringify({ ns: ns, keys: list }),
          function (status, body) {
            var raw = {};
            try { raw = JSON.parse(body) || {}; } catch (e) { raw = {}; }
            var box = {};
            Object.keys(raw).forEach(function (k) {
              try { box[k] = JSON.parse(raw[k]); }
              catch (e) { box[k] = raw[k]; }
            });
            cb && cb(box);
          });
      },
      set: function (obj, cb) {
        if (!HAS_NATIVE) { cb && cb(); return; }
        var patch = {};
        Object.keys(obj || {}).forEach(function (k) {
          try { patch[k] = JSON.stringify(obj[k]); }
          catch (e) { patch[k] = 'null'; }
        });
        try { window.CLAndroid.storeSet(JSON.stringify({ ns: ns, patch: patch })); }
        catch (e) { /* 忽略 */ }
        cb && cb();
      },
      remove: function (keys, cb) { cb && cb(); },
      clear: function (cb) { cb && cb(); }
    };
  }

  window.chrome = window.chrome || {};
  window.chrome.storage = {
    local: makeArea('local'),
    sync: makeArea('sync')
  };
  window.chrome.runtime = {
    lastError: null,
    id: 'chanlens-android',
    // App 里没有 background service worker，直接拒绝，
    // app.js / datasource.js 的 catch 会自动回退到直连 CLMarket
    sendMessage: function () {
      return Promise.reject(new Error('安卓端无 background 进程'));
    },
    getURL: function (p) { return p; }
  };

  bridgeLog('bridge.js 就绪，原生桥: ' + HAS_NATIVE);
})();
