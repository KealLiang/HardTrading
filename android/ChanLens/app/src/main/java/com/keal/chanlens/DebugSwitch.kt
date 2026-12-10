package com.keal.chanlens

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import android.webkit.WebView
import android.widget.Toast

/**
 * WebView 远程调试（CDP）开关。
 *
 * 背景：`WebView.setWebContentsDebuggingEnabled(true)` 一旦常开，
 * 手机只要通过 USB 连到任意一台装了 adb 的电脑，对方就能
 * `adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>`
 * 连进来读完整 DOM、执行任意 JS、拿到页面上的全部数据 ——
 * 而且**锁屏状态下照样成立**（实测过），不需要解锁、不需要授权弹窗。
 *
 * 所以正式包默认关掉，想调试时用一条 adb 广播打开：
 *   adb shell am broadcast -a com.keal.chanlens.DEBUG_CDP --ez enable true
 * 开一次就记在 SharedPreferences 里，之后一直有效，直到显式关掉。
 *
 * 注意：这个开关只管"网页那层"能不能被 DevTools 连，跟 manifest 里的
 * `android:debuggable`（JDWP、能给 Kotlin 打断点）是两套独立机制，
 * 互不影响 —— 这也是 release 包不需要装 debug 包也能调网页的原因。
 */
object DebugSwitch {

    private const val PREFS = "chanlens.debug"
    private const val KEY = "webview_cdp"

    const val ACTION = "com.keal.chanlens.DEBUG_CDP"
    const val EXTRA_ENABLE = "enable"

    /** debug 构建天然可调试；release 构建要看有没有显式开过 */
    fun isEnabled(ctx: Context): Boolean {
        val asked = ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .getBoolean(KEY, false)
        return BuildConfig.DEBUG || asked
    }

    fun set(ctx: Context, on: Boolean) {
        // 用 commit 而不是 apply：apply 是异步落盘的，而发完广播紧接着就要
        // am force-stop，进程被杀时写入可能还没落地，开关就丢了。
        ctx.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            .edit().putBoolean(KEY, on).commit()
        // 这是个进程级静态开关，对之后创建的 WebView 一定生效；
        // 已在运行的那一个不一定立即生效，所以提示重启。
        WebView.setWebContentsDebuggingEnabled(on)
        Log.i(JsBridge.TAG, "webview CDP = $on")
    }
}

class DebugReceiver : BroadcastReceiver() {
    override fun onReceive(ctx: Context, intent: Intent) {
        if (intent.action != DebugSwitch.ACTION) return
        val on = intent.getBooleanExtra(DebugSwitch.EXTRA_ENABLE, false)
        DebugSwitch.set(ctx.applicationContext, on)
        Toast.makeText(
            ctx,
            "WebView 调试已${if (on) "开启" else "关闭"}，重启 App 后生效",
            Toast.LENGTH_SHORT
        ).show()
    }
}
