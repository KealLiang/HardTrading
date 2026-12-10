# 自用 App，未开启混淆。如需开启，保留 JS 桥接类的公开方法。
-keepclassmembers class com.keal.chanlens.JsBridge {
    @android.webkit.JavascriptInterface <methods>;
}
