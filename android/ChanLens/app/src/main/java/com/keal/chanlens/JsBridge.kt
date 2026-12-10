package com.keal.chanlens

import android.annotation.SuppressLint
import android.app.Activity
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import android.util.Log
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import okhttp3.Call
import okhttp3.Callback
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

/**
 * JS 与原生之间的唯一通道。
 *
 * 存在意义只有一个：WebView 里的页面受同源策略约束，无法直接跨域请求
 * 东方财富 / 新浪的行情接口（Chrome 扩展靠 host_permissions 绕过）。
 * 这里由原生 OkHttp 代发请求，再把响应文本回灌给 JS，彻底绕开 CORS。
 *
 * 回调方向（native -> JS）统一走 evaluateJavascript 调用 CLNative.resolve。
 * 响应体用 Base64 传递，避免任何引号/换行/Unicode 转义问题。
 */
class JsBridge(
    private val activity: Activity,
    private val webView: WebView
) {
    private val main = Handler(Looper.getMainLooper())

    private val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .callTimeout(30, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    /** 抽屉打开时由 JS 置位，用于接管返回键。
     *  字段名不能叫 backIntercepted：Kotlin 会为它自动生成 setBackIntercepted(Z)V，
     *  与下面 JS 要调的同名方法产生 JVM 签名冲突。 */
    @Volatile
    var backInterceptedState: Boolean = false

    /* ------------------------------------------------------------------ 网络 */

    /** 同时在跑的请求数上限。批量导入自选时 JS 会一口气发几十个请求，
     *  CDN 会把这种突发当成爬虫，返回空响应甚至临时拒绝。排队放行即可。 */
    private val inflightLock = Any()
    private var inflight = 0

    /**
     * @param payload JSON: {"url": "...", "headers": {...}, "retry": 2}
     * @param cbId    回调 id，结果通过 CLNative.resolve(cbId, status, base64Body) 回传
     *
     * 为什么要重试：东财的 push2 / push2his 走的是两家 CDN，实测会**间歇性**
     * 直接断开连接（OkHttp 报 "unexpected end of stream"、curl 报
     * "Empty reply from server"），同一个 URL 重发一次常常就正常了。
     * 这类失败发生在请求已发出之后，OkHttp 自己的 retryOnConnectionFailure
     * 不会兜，必须在应用层补。重试时带上 Connection: close，
     * 强制换一条新连接，避免复用那条已经半死的 keep-alive 连接。
     */
    @JavascriptInterface
    fun httpGet(payload: String, cbId: String) {
        val url: String
        val headers: Map<String, String>
        val maxRetry: Int
        try {
            val o = JSONObject(payload)
            val map = LinkedHashMap<String, String>()
            o.optJSONObject("headers")?.let { ho ->
                val it = ho.keys()
                while (it.hasNext()) {
                    val k = it.next()
                    map[k] = ho.optString(k)
                }
            }
            url = o.getString("url")
            headers = map
            maxRetry = o.optInt("retry", DEFAULT_RETRY).coerceIn(0, 5)
        } catch (e: Exception) {
            emit(cbId, 0, "payload 解析失败: ${e.message}")
            return
        }
        start(cbId, url, headers, 0, maxRetry)
    }

    private fun start(
        cbId: String,
        url: String,
        headers: Map<String, String>,
        attempt: Int,
        maxRetry: Int
    ) {
        synchronized(inflightLock) {
            if (inflight >= MAX_INFLIGHT) {
                // 不阻塞 JS 桥线程，等一会儿再排进来
                main.postDelayed({ start(cbId, url, headers, attempt, maxRetry) }, QUEUE_DELAY_MS)
                return
            }
            inflight++
        }

        val builder = Request.Builder().url(url).get()
        headers.forEach { (k, v) -> builder.header(k, v) }
        if (!headers.keys.any { it.equals("User-Agent", true) }) {
            builder.header("User-Agent", UA_MOBILE)
        }
        if (attempt > 0) builder.header("Connection", "close")

        val done: () -> Unit = {
            synchronized(inflightLock) { if (inflight > 0) inflight-- }
        }

        val retryOrFail: (String) -> Unit = { why ->
            done()
            if (attempt < maxRetry) {
                val backoff = RETRY_BACKOFF_MS[minOf(attempt, RETRY_BACKOFF_MS.size - 1)]
                Log.w(TAG, "httpGet 重试 ${attempt + 1}/$maxRetry（$why）: ${url.take(60)}")
                main.postDelayed(
                    { start(cbId, url, headers, attempt + 1, maxRetry) },
                    backoff
                )
            } else {
                Log.w(TAG, "httpGet 放弃: $why")
                emit(cbId, 0, "网络失败: $why")
            }
        }

        http.newCall(builder.build()).enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                retryOrFail(e.message ?: e.javaClass.simpleName)
            }

            override fun onResponse(call: Call, resp: Response) {
                resp.use {
                    if (it.code <= 0) {
                        // 有些 CDN 会回一个没有状态码的响应，同样当失败处理
                        retryOrFail("空响应")
                        return
                    }
                    val body = try {
                        it.body?.string().orEmpty()
                    } catch (e: Exception) {
                        Log.w(TAG, "read body failed: ${e.message}")
                        ""
                    }
                    done()
                    emit(cbId, it.code, body)
                }
            }
        })
    }

    /* ------------------------------------------------------------------ 存储 */

    /** @param payload JSON: {"ns":"local"|"sync", "keys":["a","b"] 或 null 表示全部} */
    @JavascriptInterface
    fun storeGet(payload: String, cbId: String) {
        val out = JSONObject()
        val ns: String
        val keys: org.json.JSONArray?
        try {
            val o = JSONObject(payload)
            ns = o.optString("ns", "local")
            keys = o.optJSONArray("keys")
        } catch (e: Exception) {
            Log.w(TAG, "storeGet payload 解析失败: ${e.message}")
            emit(cbId, 200, "{}")
            return
        }
        val prefs = prefs(ns)
        try {
            if (keys == null) {
                @Suppress("UNCHECKED_CAST")
                (prefs.all as Map<String, Any?>).forEach { (k, v) ->
                    if (v is String) out.put(k, v)
                }
            } else {
                for (i in 0 until keys.length()) {
                    val k = keys.optString(i)
                    prefs.getString(k, null)?.let { out.put(k, it) }
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "storeGet failed: ${e.message}")
        }
        emit(cbId, 200, out.toString())
    }

    /** @param payload JSON: {"ns":"local", "patch":{"key":"<json string>"}} */
    @JavascriptInterface
    fun storeSet(payload: String) {
        try {
            val o = JSONObject(payload)
            val ns = o.optString("ns", "local")
            val patch = o.optJSONObject("patch") ?: return
            val editor = prefs(ns).edit()
            val it = patch.keys()
            while (it.hasNext()) {
                val k = it.next()
                editor.putString(k, patch.optString(k))
            }
            editor.apply()
        } catch (e: Exception) {
            Log.w(TAG, "storeSet failed: ${e.message}")
        }
    }

    /* ------------------------------------------------------------------ 杂项 */

    /**
     * 把网页的 <a download> 内容落盘。
     * WebView 自己不会触发下载，所以导出 JSON / 保存截图都走这里。
     *
     * Android 10 起写公共「下载」目录要走 MediaStore（无需任何权限，文件管理器
     * 里「下载」就能看到）；在此之前回退到应用私有目录（老设备没权限写公共区）。
     *
     * @param fileName 建议文件名
     * @param base64   文件内容（data URI 中逗号之后的部分）
     */
    @JavascriptInterface
    fun saveFile(fileName: String, base64: String) {
        try {
            val bytes = Base64.decode(base64, Base64.DEFAULT)
            val safe = fileName.replace(Regex("[^A-Za-z0-9._\\-一-龥]"), "_")
            val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                if (saveToPublicDownloads(safe, bytes)) "已保存到 下载/$safe" else null
            } else null
            val msg = hint ?: saveToPrivate(safe, bytes)
            Log.d(TAG, "saveFile: $msg")
            main.post { Toast.makeText(activity, msg, Toast.LENGTH_LONG).show() }
        } catch (e: Exception) {
            Log.w(TAG, "saveFile failed: ${e.message}")
            main.post {
                Toast.makeText(activity, "保存失败: ${e.message}", Toast.LENGTH_SHORT).show()
            }
        }
    }

    /** 写公共 Downloads（MediaStore，Android 10+）。同名文件系统会自动加 (1) 之类后缀。 */
    private fun saveToPublicDownloads(name: String, bytes: ByteArray): Boolean {
        val resolver = activity.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, name)
            put(MediaStore.Downloads.MIME_TYPE, mimeOf(name))
            put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val uri: Uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
            ?: return false
        try {
            resolver.openOutputStream(uri)?.use { it.write(bytes) } ?: return false
            values.clear()
            values.put(MediaStore.Downloads.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
            return true
        } catch (e: Exception) {
            resolver.delete(uri, null, null)
            throw e
        }
    }

    /** 老设备（Android 9-）回退：应用私有目录，路径会在提示里完整给出。 */
    private fun saveToPrivate(name: String, bytes: ByteArray): String {
        val dir = activity.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS) ?: activity.filesDir
        if (!dir.exists()) dir.mkdirs()
        val file = java.io.File(dir, name)
        file.writeBytes(bytes)
        return "已保存到 ${file.absolutePath}"
    }

    private fun mimeOf(name: String): String = when {
        name.endsWith(".json", true) -> "application/json"
        name.endsWith(".png", true) -> "image/png"
        name.endsWith(".csv", true) -> "text/csv"
        else -> "application/octet-stream"
    }

    @JavascriptInterface
    fun setBackIntercepted(v: Boolean) {
        backInterceptedState = v
    }

    /** 网页切换标的时回传当前代码，供下次启动恢复。
     *  单独用一个 prefs 文件，避免和 JS 自己的存储键混在一起。 */
    @JavascriptInterface
    fun setLastCode(code: String) {
        val c = code.trim()
        if (!c.matches(Regex("\\d{6}"))) return
        nativePrefs().edit().putString(KEY_LAST_CODE, c).apply()
    }

    /** 上次查看的标的代码，没有则返回 null */
    fun lastCode(): String? = nativePrefs().getString(KEY_LAST_CODE, null)

    @JavascriptInterface
    fun toast(msg: String) {
        main.post { Toast.makeText(activity, msg, Toast.LENGTH_SHORT).show() }
    }

    /* ------------------------------------------------------------------ 通知 */

    /** 通知渠道：追踪股状态跃迁（破失效/动盈/目标/时机）。ID 只认字符串，改文案随便。
     *  v2（1.9.12）：IMPORTANCE_HIGH 在 HyperOS 上默认并不带震动 —— 渠道属性首次
     *  创建后不可更改，必须换新 ID 才能补上 enableVibration/pattern。 */
    private val channelTrack = "track_v2"
    private val reqNotifyPerm = 1001

    /** JS 调用入口：追踪状态跃迁时发系统通知。
     *  @param title 通常是「股票名 追踪提醒」；body 是状态文案（与卡片里同一段）
     *  @param code 6 位代码；非空且合法时点通知直接跳到该股页面（1.9.13） */
    @JavascriptInterface
    fun notify(title: String, body: String, code: String) {
        main.post { showNotification(title, body, code) }
    }

    private fun showNotification(title: String, body: String, code: String) {
        val ctx = activity
        // Android 13+（targetSdk 34）通知是运行时权限：没授权就先请求一次，
        // 本次通知放弃 —— 用户批下来之后，下一次跃迁自然就有了。拒绝后系统
        // 不再弹框，想再给只能去系统设置（app 内「测试-通知」按钮会引导）。
        if (Build.VERSION.SDK_INT >= 33 &&
            ctx.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) !=
            android.content.pm.PackageManager.PERMISSION_GRANTED
        ) {
            ctx.requestPermissions(
                arrayOf(android.Manifest.permission.POST_NOTIFICATIONS),
                reqNotifyPerm
            )
            return
        }
        val nm = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as? android.app.NotificationManager
            ?: return
        // 渠道每次创建是幂等的，属性以第一次为准 —— importance 定 HIGH，
        // 横幅+震动，决策时刻值得打扰；嫌吵可在系统设置里把这条渠道调低。
        if (Build.VERSION.SDK_INT >= 26) {
            // 1.9.12 换渠道 ID 前的旧类别还留在系统设置里，列表会看到两条同名
            // 「追踪提醒」—— 幂等删掉（用户没在里面存过任何有用设置）
            nm.deleteNotificationChannel("track")
            nm.createNotificationChannel(
                android.app.NotificationChannel(
                    channelTrack, "追踪提醒", android.app.NotificationManager.IMPORTANCE_HIGH
                ).apply {
                    description = "追踪股破失效位/动盈/目标/时机变化时提醒"
                    enableVibration(true)
                    vibrationPattern = longArrayOf(0, 300, 200, 300)   // 双短震，别像闹钟
                    enableLights(true)
                }
            )
        }
        // 点通知跳到对应股：code 塞进 extra，MainActivity（singleTop）onNewIntent
        // 里 evaluate ChanLensApp.open(code)。requestCode 按 code 哈希隔离，
        // 否则同 requestCode 的 PendingIntent 共享 extras —— 点旧通知会跳到最新那只。
        val safeCode = if (code.matches(Regex("\\d{6}"))) code else null
        val tap = android.app.PendingIntent.getActivity(
            ctx,
            safeCode?.hashCode() ?: 0,
            android.content.Intent(ctx, MainActivity::class.java).setFlags(
                android.content.Intent.FLAG_ACTIVITY_NEW_TASK or
                    android.content.Intent.FLAG_ACTIVITY_SINGLE_TOP
            ).apply { safeCode?.let { putExtra(MainActivity.EXTRA_TRACK_CODE, it) } },
            android.app.PendingIntent.FLAG_IMMUTABLE or android.app.PendingIntent.FLAG_UPDATE_CURRENT
        )
        val icon = ctx.applicationInfo.icon
        val b = if (Build.VERSION.SDK_INT >= 26)
            android.app.Notification.Builder(ctx, channelTrack)
        else
            @Suppress("DEPRECATION") android.app.Notification.Builder(ctx)
        b.setSmallIcon(icon)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(android.app.Notification.BigTextStyle().bigText(body))
            .setContentIntent(tap)
            .setAutoCancel(true)
        try {
            // 每次跃迁都是独立的提醒，用时间戳当 id，互不覆盖
            nm.notify((System.currentTimeMillis() and 0x7FFFFFFF).toInt(), b.build())
        } catch (e: Exception) {
            Log.w("ChanLens", "notify failed", e)
        }
    }

    /**
     * 真·全屏：连系统的状态栏/导航栏一起隐藏。
     *
     * 网页里只做 CSS 全屏的话，横屏时系统栏仍吃掉约 55px CSS（小米 14 实测
     * 视口 851×345，物理是 1200×2670 / 3x = 400×890）。这两个条一藏，
     * 横屏视口能回到 400，画布多拿 13% 的高度。
     *
     * 用 Android 11(API 30) 的 Window.setDecorFitsSystemWindows / insetsController，
     * 不需要 androidx.core —— 本项目刻意不引 androidx，包才 1.2MB。
     * API 30 以下直接跳过：应用内 CSS 全屏照样生效，只是系统栏还在。
     */
    @SuppressLint("NewApi")
    @JavascriptInterface
    fun setImmersive(v: Boolean) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            Log.i(TAG, "setImmersive($v) 跳过：SDK ${Build.VERSION.SDK_INT} < 30")
            return
        }
        main.post {
            try {
                val w = activity.window
                // false = 内容可以画到系统栏区域后面
                w.setDecorFitsSystemWindows(!v)
                val ic = w.insetsController
                if (ic == null) {
                    Log.w(TAG, "setImmersive($v) 失败：insetsController 为 null")
                    return@post
                }
                val bars = android.view.WindowInsets.Type.statusBars() or
                    android.view.WindowInsets.Type.navigationBars()
                if (v) ic.hide(bars) else ic.show(bars)
                // 让系统栏的显隐真正落到 WebView 的尺寸上：不主动请求一次布局，
                // WebView 可能还是按旧的可视区算 innerHeight（表现就是"隐藏了
                // 但页面一点没变大"）。
                w.decorView.requestApplyInsets()
                Log.i(TAG, "setImmersive($v) 完成 focused=${w.decorView.hasWindowFocus()}")
            } catch (e: Exception) {
                Log.w(TAG, "setImmersive failed: ${e.message}")
            }
        }
    }

    @JavascriptInterface
    fun log(msg: String) {
        Log.d("$TAG/JS", msg)
    }

    /* -------------------------------------------------------------- 内部实现 */

    private fun prefs(ns: String) =
        activity.getSharedPreferences("chanlens_$ns", Context.MODE_PRIVATE)

    private fun nativePrefs() =
        activity.getSharedPreferences("chanlens_native", Context.MODE_PRIVATE)

    private fun emit(cbId: String, status: Int, body: String) {
        val b64 = Base64.encodeToString(body.toByteArray(Charsets.UTF_8), Base64.NO_WRAP)
        // cbId 由 JS 生成（形如 c17），b64 不含引号，可直接拼接
        val js = "CLNative.resolve('$cbId',$status,'$b64')"
        main.post {
            try {
                webView.evaluateJavascript(js, null)
            } catch (e: Exception) {
                Log.w(TAG, "emit failed: ${e.message}")
            }
        }
    }

    companion object {
        const val TAG = "ChanLens"
        const val KEY_LAST_CODE = "last_code"
        const val DEFAULT_RETRY = 2
        const val MAX_INFLIGHT = 6
        const val QUEUE_DELAY_MS = 120L
        val RETRY_BACKOFF_MS = longArrayOf(300L, 900L, 1800L)
        const val UA_MOBILE =
            "Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36"
    }
}
