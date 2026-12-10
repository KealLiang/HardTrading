package com.keal.chanlens

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.util.Log
import android.view.KeyEvent
import android.view.View
import android.webkit.ConsoleMessage
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.TextView
import android.widget.Toast

/**
 * 整个 App 只有一个 Activity：全屏 WebView 托管 assets/index.html。
 * 缠论引擎、K 线渲染、UI 全部是网页代码，原生只提供三样东西：
 *   1. 网络（绕开 CORS）  2. 持久化存储  3. 返回键与生命周期
 */
class MainActivity : Activity() {

    private lateinit var webView: WebView
    private lateinit var bridge: JsBridge
    private lateinit var bootHint: TextView

    private var backPressedAt = 0L

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)

        webView = findViewById(R.id.webview)
        bootHint = findViewById(R.id.bootHint)
        bridge = JsBridge(this, webView)

        configureWebView(webView)
        webView.addJavascriptInterface(bridge, "CLAndroid")

        // WebView 远程调试（CDP）：桌面 Chrome 打开 chrome://inspect 就能断点/看 Console。
        //
        // 为什么不直接按 BuildConfig.DEBUG 判断：debug 包和 release 包签名不同，
        // 同一个包名无法互相覆盖（INSTALL_FAILED_UPDATE_INCOMPATIBLE），
        // 想从 debug 换回 release 就得卸载重装、丢掉自选股数据。
        // 所以 release 包保留被调试的**能力**，但默认关，靠 adb 广播按需打开：
        //   adb shell am broadcast -a com.keal.chanlens.DEBUG_CDP --ez enable true
        // 常开是不安全的 —— 手机连到任意一台有 adb 的电脑都能被读走页面数据，
        // 锁屏状态下也一样。详见 DebugSwitch.kt。
        WebView.setWebContentsDebuggingEnabled(DebugSwitch.isEnabled(this))

        logEnv()

        // 恢复上次看的标的。手机后台被回收后能直接回到原来那只，
        // 而不是跳回自选第一只。
        // 1.9.13：点追踪通知冷启动 → extra 里的 code 优先于 lastCode。
        val last = bridge.lastCode()
        val track = intent?.getStringExtra(EXTRA_TRACK_CODE)
        val url = when {
            !track.isNullOrBlank() && track.matches(Regex("\\d{6}")) -> "$ASSET_URL?code=$track"
            !last.isNullOrBlank() -> "$ASSET_URL?code=$last"
            else -> ASSET_URL
        }
        Log.i(JsBridge.TAG, "load $url")
        webView.loadUrl(url)
    }

    /** 点通知跳转（app 已在前台/后台存活时走这里，singleTop 不新开实例）。
     *  页面热着，直接 evaluate 切标的；ChanLensApp 没就绪时（极端时序）静默跳过，
     *  页面自己会恢复上次状态，不至于白屏。 */
    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (intent == null) return
        setIntent(intent)
        val code = intent.getStringExtra(EXTRA_TRACK_CODE) ?: return
        if (!code.matches(Regex("\\d{6}"))) return
        Log.i(JsBridge.TAG, "notify tap -> open $code")
        webView.evaluateJavascript(
            "window.ChanLensApp && ChanLensApp.open('$code')", null
        )
    }

    /** 真机排障第一手信息：机型、屏幕 dp、WebView 版本。
     *  用 `adb logcat -s ChanLens` 就能看到。 */
    private fun logEnv() {
        val dm = resources.displayMetrics
        val wv = try {
            WebView.getCurrentWebViewPackage()?.versionName ?: "unknown"
        } catch (e: Exception) {
            "unknown"
        }
        Log.i(
            JsBridge.TAG,
            "device=${Build.MANUFACTURER} ${Build.MODEL} " +
                "android=${Build.VERSION.RELEASE} (API ${Build.VERSION.SDK_INT})"
        )
        Log.i(
            JsBridge.TAG,
            "screen=${dm.widthPixels}x${dm.heightPixels} " +
                "density=${dm.density} widthDp=${(dm.widthPixels / dm.density).toInt()}"
        )
        Log.i(JsBridge.TAG, "webview=$wv")
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView(wv: WebView) {
        val s = wv.settings
        s.javaScriptEnabled = true
        s.domStorageEnabled = true
        s.databaseEnabled = true
        s.mediaPlaybackRequiresUserGesture = false
        s.mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
        s.cacheMode = WebSettings.LOAD_NO_CACHE
        s.textZoom = 100
        s.useWideViewPort = true
        s.loadWithOverviewMode = false
        // targetSdk 30+ 起 file:// 默认被禁，而页面是从 file:///android_asset/
        // 加载的，必须显式打开。本 App 只加载自己的资源且拦截了一切跳转，
        // 不存在外部页面读本地文件的风险。
        s.allowFileAccess = true
        s.allowContentAccess = false
        // 关闭系统双指缩放，图表缩放由 JS 手势自行处理，避免两套缩放打架
        s.builtInZoomControls = false
        s.displayZoomControls = false
        s.setSupportZoom(false)

        wv.webViewClient = object : WebViewClient() {

            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                // 页面里不应发生跳转，一律拦掉，防止误触打开浏览器
                Log.d(JsBridge.TAG, "blocked navigation: ${request.url}")
                return true
            }

            override fun onPageFinished(view: WebView, url: String) {
                bootHint.visibility = View.GONE
            }

            override fun onReceivedError(
                view: WebView,
                request: WebResourceRequest,
                error: android.webkit.WebResourceError?
            ) {
                if (request.isForMainFrame) {
                    Log.e(JsBridge.TAG, "load failed: ${error?.description}")
                }
            }
        }

        wv.webChromeClient = object : WebChromeClient() {
            // JS 的 console.log 直接进 Logcat，调试时非常关键
            override fun onConsoleMessage(m: ConsoleMessage): Boolean {
                val level = when (m.messageLevel()) {
                    ConsoleMessage.MessageLevel.ERROR -> "E"
                    ConsoleMessage.MessageLevel.WARNING -> "W"
                    else -> "D"
                }
                Log.d(
                    JsBridge.TAG,
                    "[$level] ${m.message()}  @${m.sourceId()}:${m.lineNumber()}"
                )
                return true
            }

            override fun onProgressChanged(view: WebView, newProgress: Int) {
                if (newProgress >= 100) bootHint.visibility = View.GONE
            }
        }
    }

    override fun onBackPressed() {
        // 抽屉打开时先关抽屉，由 JS 通过 setBackIntercepted 告知
        if (bridge.backInterceptedState) {
            webView.evaluateJavascript("CLMobile.closeDrawers()", null)
            return
        }
        val now = android.os.SystemClock.elapsedRealtime()
        if (now - backPressedAt > 2000) {
            backPressedAt = now
            Toast.makeText(this, "再按一次退出", Toast.LENGTH_SHORT).show()
        } else {
            super.onBackPressed()
        }
    }

    override fun onKeyDown(keyCode: Int, event: KeyEvent?): Boolean {
        // 网页里的搜索框焦点处理交给 WebView 自己，这里不做拦截
        return super.onKeyDown(keyCode, event)
    }

    override fun onResume() {
        super.onResume()
        // 首次 onResume 可能早于页面脚本执行完，那时 CLMobile 还不存在，
        // 直接调会在 Console 里抛 ReferenceError，所以先判存在性。
        webView.evaluateJavascript(
            "window.CLMobile && CLMobile.onResume && CLMobile.onResume()", null
        )
    }

    override fun onDestroy() {
        webView.destroy()
        super.onDestroy()
    }

    companion object {
        const val ASSET_URL = "file:///android_asset/index.html"
        const val EXTRA_TRACK_CODE = "track_code"
    }
}
