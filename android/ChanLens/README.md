# ChanLens 缠论透镜 · 安卓版

把 `D:\Trading\plugins\chanlens` 这个 Chrome 扩展搬到手机上用的安卓壳。

**核心设计：网页代码不是复制一份，而是每次从插件目录同步。**
`core/chan.js`（缠论引擎）、`chart/renderer.js`（自绘 K 线）一行没改，
改一次引擎，浏览器插件和手机 App 同时生效。

---

## 一、这套东西是怎么拼起来的

| 部分 | 位置 | 说明 |
|------|------|------|
| 缠论引擎 / 渲染 / 面板 | `app/src/main/assets/core|chart|ui|app/` | **从插件同步**，由 `tools/sync_web.py` 拷贝，不要手改 |
| 运行时垫片 | `assets/mobile/bridge.js` | 接管 `fetch` → 原生 OkHttp；伪造 `chrome.storage` |
| 手机外壳改造 | `assets/mobile/patch.js` `ui.js` `touch.js` `mark.js` `names.js` `mobile.css` | 单图模式、左右抽屉、触摸手势、跨周期标记线、名称兜底、横竖屏布局 |
| 页面入口 | `assets/index.html` | 从插件的 `app/app.html` 改写而来 |
| 原生部分 | `app/src/main/java/com/keal/chanlens/` | 只有 3 个文件：WebView + 桥接（约 350 行 Kotlin） |

**原生只做三件事**，其余全是网页：

1. **网络** — WebView 受同源策略限制，取不到东财/新浪的行情（扩展靠
   `host_permissions` 绕过）。`JsBridge.httpGet` 用 OkHttp 代发请求，
   结果以 Base64 回传，彻底绕开 CORS。
2. **存储** — `chrome.storage.local/sync` → `SharedPreferences`。
3. **杂项** — 返回键接管、文件落盘（导出 JSON / 截图）。

### 为什么不用 Capacitor / Cordova

因为这套代码**本来就是纯前端**（自绘 canvas，没有依赖网站 DOM）。
引一层 node 工具链只会多出要学的东西，收益为零。原生壳只有 3 个文件。

---

## 二、环境（已装好，不需要 Android Studio）

安卓构建环境已装在 `D:\Coding\apps\Android\`，是纯命令行工具链
（JDK 17 + Android SDK + Gradle 8.5），后续其他 App 工程共用这一份。
说明见 `D:\Coding\apps\Android\README.md`。

它和你机器上已有的 JDK 8 互不影响 —— 构建脚本只在执行时临时注入 JDK 17，
**不设全局 `JAVA_HOME`**。

编译：

```bash
python D:\Coding\apps\Android\tools\build.py D:\Trading\android\ChanLens
```

产出 `app\build\outputs\apk\debug\app-debug.apk`。首次约 3 分钟（要拉 AGP/Kotlin/OkHttp），
之后增量构建 20 秒左右。

装到手机：

```bash
python D:\Coding\apps\Android\tools\install_apk.py app\build\outputs\apk\debug\app-debug.apk
```

嫌敲命令麻烦就双击 `D:\Coding\apps\Android\build.cmd`，把工程目录拖进去回车。

> 以后想用 Android Studio 也可以：装好后把 SDK 路径指到
> `D:\Coding\apps\Android\Sdk` 即可复用，不用再下一份 SDK。

---

## 三、手机开启 USB 调试

1. 手机 `设置 → 关于手机` → 连点「版本号」7 次，开启开发者模式
2. `设置 → 系统 → 开发者选项` → 打开 **USB 调试**
3. 数据线连电脑，手机上弹「允许 USB 调试吗」→ 允许
4. 验证：`D:\Coding\apps\Android\Sdk\platform-tools\adb.exe devices` 能列出你的设备

### 小米 14 / HyperOS 专用步骤（本项目的目标机型）

HyperOS 的入口位置和原生安卓不一样，而且**必须开两个开关**才装得上：

1. 开开发者选项：`设置 → 我的设备 → 全部参数` → 连点 **OS 版本** 7 次
   （HyperOS 叫「OS 版本」，不叫「版本号」）
2. 进开发者选项：`设置 → 更多设置 → 开发者选项`
   （在「更多设置」下面，**不在**「系统」里）
3. 打开 **USB 调试**
4. 打开 **USB 调试（安全设置）** ← 小米特有。不开这条，`adb install`
   会被系统静默拒绝，报错是 `INSTALL_FAILED_USER_RESTRICTED`
5. 打开 **USB 安装**（有些版本叫「允许通过 USB 安装应用」）
6. 数据线连上后，下拉通知栏把「USB 用于」改成 **传输文件（MTP）**。
   停在「仅充电」的话 adb 认不到设备
7. 弹「允许 USB 调试吗」→ 勾选「一律允许」→ 确定

装不上时的对照表：

| 现象 | 原因 |
|------|------|
| `adb devices` 显示 `unauthorized` | 手机上没点允许，或重插后指纹变了（撤销授权重来） |
| `INSTALL_FAILED_USER_RESTRICTED` | 「USB 调试（安全设置）」没开 |
| 提示「纯净模式」拦截安装 | 改用 adb 安装即可绕过（adb 不走这条检查） |
| 桌面图标出来了但闪退 | 抓日志看：`python D:\Coding\apps\Android\tools\device.py log` |

一键操作（不用记 adb 路径）：

```bash
python D:\Coding\apps\Android\tools\device.py check            # 看机型/系统/屏幕dp/WebView 版本
python D:\Coding\apps\Android\tools\device.py install <apk路径> # 安装
python D:\Coding\apps\Android\tools\device.py run <apk路径>     # 装完启动并抓 20 秒日志
```

> 开发者选项里的 **「启用 MIUI 优化」建议保持开启**，
> 关掉会导致部分系统 WebView 行为异常。

---

## 四、先看效果 —— 不需要安卓环境

不用装任何安卓环境，只是想先看看手机版长什么样、好不好用：

```bash
node tools/make_preview.js      # 生成 tools/preview.html
```

双击打开 `tools/preview.html`，**就是一个能点、能拖、能捏合的完整界面**，
数据用的是离线快照（茅台 / 平安银行 / 宁德时代日线）。

```
F12 → 点左上角⌗图标切设备模拟 → 选 iPhone 12 Pro / Pixel 5
```

自选股、周期切换、参数抽屉、全览、导出、双指缩放全都能试。
它内部注入了一个模拟的原生桥，所以 `bridge.js` 以为自己在安卓里跑。

> 这一页是独立的，不会被 `sync_web.py` 覆盖，也不进 APK。
> 改了 `mobile/` 下的东西重新跑一次 `make_preview.js` 就能看到最新效果。

---

## 五、调试方式（两个工具配合用）

安卓原生调试和 Web 开发不一样，但**这个 App 90% 是网页**，所以主力是第二个。

### 1. Logcat —— 看原生日志

底部 `Logcat` 面板，过滤框输入 `ChanLens`，回车。

已接好的日志：

- `ChanLens` —— 原生层（网络、存储、保存文件）
- `ChanLens/JS` —— 网页里 `console.log` 的内容（`WebChromeClient.onConsoleMessage` 转发）
- `[E]` / `[W]` 前缀会标出网页的 error / warning

### 2. 远程调试 WebView —— 改界面时用这个（重点）

因为界面是网页，**可以直接用桌面 Chrome 的 DevTools 调试手机上的页面**，
断点、Console、元素检查全都能用，和调试普通网页完全一样。

1. 手机用数据线连着，App 保持前台运行
2. 电脑 Chrome 打开 `chrome://inspect`
3. 等一下，会列出 `ChanLens` 对应的 WebView，点 **inspect**
4. 弹出的 DevTools 里：
   - **Console** 里能直接敲 JS，比如 `CLMobile.allViews()[0].window` 看当前窗口
   - **Elements** 面板能改 CSS，改满意了再写回 `mobile.css`
   - **Sources** 里能给 `chan.js` 打断点，看每一层结构怎么算出来的

#### release 版也能调试 —— 但默认是关的

`MainActivity` 里的开关是：

```kotlin
WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG || DebugSwitch.isEnabled(this))
```

即 **debug 包天然可调试，release 包需要显式打开一次**：

```bash
node tools/devtools_eval.js --debug-on     # 开（会顺带重启 App），开一次一直有效
node tools/devtools_eval.js --debug-off    # 关（调试完建议关掉）
```

等价于手写：`adb shell am broadcast -n com.keal.chanlens/.DebugReceiver -a com.keal.chanlens.DEBUG_CDP --ez enable true`

**为什么要留这个口子，而不是直接装 debug 包？** debug 包和 release 包的签名不同，
同一个包名不能互相覆盖（`INSTALL_FAILED_UPDATE_INCOMPATIBLE`），
从 debug 换回 release 必须卸载重装、自选股数据一起没。
release 包保留「可被调试」的能力，就不用在两套包之间反复横跳了。

**为什么不干脆常开？** `setWebContentsDebuggingEnabled(true)` 一旦常开，
手机只要通过 USB 连到任意一台装了 adb 的电脑，对方执行一条
`adb forward tcp:9222 localabstract:webview_devtools_remote_<pid>` 就能连进来，
读完整 DOM、执行任意 JS、拿走页面上的全部数据 —— **而且锁屏状态下照样成立**
（这条是实测出来的，不是推测），既不需要解锁，也没有任何授权弹窗。
所以正式包默认关，用的时候再开。

**这两件事互不相干**，别搞混：

| | 原生调试（JDWP） | WebView 调试（CDP） |
|---|---|---|
| 开关 | manifest 的 `android:debuggable`，由 buildType 决定 | `setWebContentsDebuggingEnabled()`，运行时代码决定 |
| 能看到 | Kotlin 栈、断点、变量 | 只有网页那层：DOM / JS / 网络 / Console |
| 需要 debug 包 | 需要 | **不需要** |

所以「装 release 包还能调网页」并不矛盾 —— 能调的是网页那层，
原生那层的断点依然只有 debug 包才有。本项目原生层极简
（一个 WebView + 桥接），几乎没有需要在 Kotlin 上打断点排查的逻辑，
这就是 **debug 包在这个项目里基本用不上**的原因。

### 3. 不改安卓也能调试界面 —— 最快的一招

绝大部分调整（布局、手势、垫片）**不需要装到手机上看**。
直接拿桌面 Chrome 打开本机的 assets 页面：

```
打开 D:\Trading\android\ChanLens\app\src\main\assets\index.html
然后 F12 → 点左上角手机图标切到设备模拟 → 选 iPhone 12 Pro / Pixel 5
```

没有安卓桥时 `bridge.js` 会自动降级走浏览器原生 `fetch`，
所以**布局和交互能 100% 还原**，只有行情请求会因为 CORS 失败。
想看带数据的完整效果，就跑下面这个冒烟测试。

### 4. 自动化冒烟测试（推荐每次改完都跑）

```bash
node tools/check_web.js    # 静态自检：同步一致性、语法、加载顺序、CSS 结构
node tools/smoke.js        # 真浏览器跑一遍：渲染 / 抽屉 / 手势 / 存储
```

`smoke.js` 会用真实 Chromium 以 390×844 手机视口加载页面，
注入一个**模拟的原生桥**（喂真实茅台日线数据），然后逐项验证：
K 线是否画出来、缠论结构数量是否正确、抽屉能否滑动、手势是否生效、
存储是否落盘。它还会输出两张截图：

- `tools/smoke_main.png` —— 主界面
- `tools/smoke_params.png` —— 参数抽屉

**这套测试不需要安卓环境，改完 CSS/JS 立刻能验证，是最高频的调试手段。**

---

## 六、日常改动流程

### 改了缠论引擎或渲染（`core/` `chart/`）

```bash
# 1. 先在插件目录验证引擎没被改坏
cd D:\Trading\plugins\chanlens
node tests/test_chan.js              # 41 项单元测试
node tools/walkforward.js            # 未来函数检测（改引擎后必跑）

# 2. 同步到安卓工程
cd D:\Trading\android\ChanLens
python tools/sync_web.py

# 3. 验证
node tools/check_web.js && node tools/smoke.js

# 4. 重新出包
python D:\Coding\apps\Android\tools\build.py D:\Trading\android\ChanLens
```

### 改了手机布局或手势（`assets/mobile/`）

直接改，然后跑 `node tools/smoke.js` 看截图，满意了再 Run 到手机。
`mobile/` 下的文件**不受 `sync_web.py` 影响**，不会被覆盖。

### 插件加了新 UI 功能 —— 最容易被忽略的一步

`sync_web.py` 只同步 `core/` `chart/` `ui/` 和 `app/app.js` `app/app.css` `app/mantra-content.js`，
**不同步 `app/app.html`** —— 手机骨架是手写的 `assets/index.html`，是另一套 DOM。
速查卡内容因此抽到了 `app/mantra-content.js`：插件、测试页、手机三端共用一份，
手机端随 `sync_web.py` 自动更新，不再需要在 `index.html` 里维护一份文案副本。

所以插件新增界面元素时，光同步代码不够：`app.js` 会去
`getElementById('新元素')`，而手机骨架里没有 → 轻则新功能在手机上没入口，
重则初始化抛错。

1.3.0 踩的就是这个（自选股分类）：插件加了 `#catBtn`（+分类）、
`#catModal`（命名弹层）、`#importCat`（导入到分类），
另外 `#ctxMenu`（右键菜单容器）手机端**一直就没有** —— 之前没有触发路径，
所以一直没暴露，加上长按映射的那一刻才会崩。

处理办法：

1. 把插件 `app.html` 新增的**结构性元素**照抄进 `index.html`，
   class 保持一致，好让 `app.css` 的样式直接生效；
2. 手机上没有的交互（右键菜单）在 `mobile/` 里补映射（见 `mobile/cats.js`）。

`check_web.js` 的 §5.5 会自动比对「JS 用到的 id 是否都在 index.html 里」，
漏了直接红 —— 不用等装到手机才发现。

### 改了原生代码（`*.kt`）

改完 Kotlin 重新执行上面的 `build.py` 即可。记得再跑一次 `check_web.js`，
它会校验「JS 调用的每个原生方法在 Kotlin 里都存在」—— 签名不匹配时它能提前拦住。

---

## 七、打包一个能长期用的 APK

调试版（debug）也能直接装到手机上用，但每次换电脑重装会因为签名不同需要先卸载。
想长期用一个固定版本，打 release 签名包：

**首次：生成 keystore（只需做一次）**

```bash
D:\Coding\apps\Android\Jdk\bin\keytool.exe -genkeypair -v ^
  -keystore D:\Trading\android\keystore\chanlens.jks -alias chanlens ^
  -keyalg RSA -keysize 2048 -validity 10000 ^
  -dname "CN=你的名字, OU=Self, O=Self, L=Unknown, ST=Unknown, C=CN"
```

按提示设密码。**keystore 和密码都要备份好** —— 以后升级 App 必须用同一把钥匙，
否则手机上会提示「应用未安装」。

**之后每次出包：**

```bash
python D:\Coding\apps\Android\tools\sign_release.py D:\Trading\android\ChanLens ^
  D:\Trading\android\keystore\chanlens.jks chanlens <密码>
```

脚本会依次做 release 构建 → zipalign → apksigner 签名 → 校验，
产物 `app\build\outputs\apk\release\app-release.apk`，拷到手机点安装即可。

> **四个参数一个都不能省。** 不传密码的话脚本会走 `getpass` 交互式询问，
> 在非交互终端（后台任务、CI）里就是**永远卡住不报错**，看起来像"构建挂了"。
> 密码是第 4 个位置参数，也可以设环境变量 `KS_PASS`。

> 自用不需要上架，也不需要 Google Play 账号。
> 手机可能提示「未知来源应用」，允许即可。
>
> 本项目里已经有一把现成的 `D:\Trading\android\keystore\chanlens.jks`（密码 `changeit`），
> 自用够用了；在意的话按上面命令重新生成一把即可。

### 换签名必须卸载重装（重要）

debug 版和 release 版用的是**两把不同的钥匙**，同一个包名无法互相覆盖：

```
INSTALL_FAILED_UPDATE_INCOMPATIBLE: Existing package com.keal.chanlens
signatures do not match newer version
```

处理办法（**卸载会清掉自选股等数据，先导出**）：

```bash
adb shell cmd package uninstall -k com.keal.chanlens   # -k 尽量保留数据
adb install  dist/ChanLens-1.1.0-release.apk
```

**结论：日常只用 release 版。** 一旦定下来就别再装 debug 版，
否则每次都要卸载重来。当前正式版本为 **1.5.2（versionCode 14）**。
需要远程调试时不用换包，一条命令打开即可：

```bash
node tools/devtools_eval.js --debug-on     # 用完记得 --debug-off
```

### 小米/HyperOS 的 `INSTALL_FAILED_USER_RESTRICTED`

`adb install` 报 `Install canceled by user`（手机上根本不弹窗）时，
**是「USB安装」这个开关没开**，不是「USB 调试」也不是「USB 调试（安全设置）」：

```
设置 → 更多设置 → 开发者选项 → USB安装（允许通过USB安装应用）→ 打开
```

小米 14 / HyperOS 1.0 的开发者选项里三个开关各管一件事，实测对照：

| 开关 | 状态 | 管什么 |
|------|------|--------|
| USB调试 | 开 | adb 能不能连上（`adb devices` 显示 device） |
| USB调试（安全设置） | 开 | 允许通过 USB 调试**修改权限或模拟点击**（`persist.security.adbinput`） |
| **USB安装** | **必须开** | **允许通过 USB 安装应用（`persist.security.adbinstall`）** ← 装不上就是这里 |

诊断命令（返回空 = 没开）：

```bash
adb shell getprop persist.security.adbinstall
```

试过无效的绕路，别浪费时间：伪装安装器 `pm install -i com.miui.packageinstaller`、
`am start -a android.intent.action.INSTALL_PACKAGE -d file:///...`
（Android 14 会拦 `file://` URI）。**只能开开关，或者用手机文件管理点开 APK 装。**

---

## 八、已知限制（诚实声明）

| 限制 | 原因 | 影响 |
|------|------|------|
| 单图（不是 PC 的三图同屏） | 手机竖屏放不下三张图 | 多级别联动降级为顶部周期切换；**引擎的多级别能力没删**，想恢复改 `patch.js` 的 `chartCount` |
| 手机端没有「站内注入」 | 扩展靠 content script 从东财/雪球页面抓代码 | 手机上直接在顶栏输入代码/拼音搜索，功能等价 |
| 触摸手势是后加的 | 原 `renderer.js` 只绑了鼠标事件 | 用 `canvas.__clv` 拿到 ChartView，调用原有的 `zoomBy/panBy/zoomFull`，**渲染逻辑零改动** |
| 导出文件落在应用私有目录 | 免存储权限（Android 10+ 分区存储） | 路径 `Android/data/com.keal.chanlens/files/Download/`，用文件管理器或 `adb pull` 取出 |

### 双指缩放和系统缩放冲突

`MainActivity` 里关了 WebView 自带缩放（`setSupportZoom(false)`），
缩放全部交给 `touch.js`，因此不会出现「两套缩放打架」。

---

## 九、手机端手势与功能

| 操作 | 效果 |
|------|------|
| 单指拖 | 左右平移，回看历史 |
| 双指捏合/张开 | 以手指中点为锚缩放 |
| 单击 | 在落点显示/收起十字光标；**横线所在的价位会标在右侧价格轴上**（1.5.2 起），信息条给该 K 线的开高低收 |
| **长按（约 0.42 秒）** | 在按下的位置放一条**纵向标记线**；再长按同一条线附近即清除 |
| 点顶栏「缠」字 | 打开**缠论心法**弹层（1.5.0 起。竖屏可见；横屏非全屏时也可见，见下） |

> **全览只用按钮**（顶栏「全览」）。1.5.1 起**取消了「双击 = 全览」**：看图时手指轻点
> 很频繁，两次轻点容易被判成双击，把刚拉好的区间一下弹回全览 —— 误触一次等于白拉。
> 双击现在的行为就是两次「单击」（第二次把光标收起），不会动视图范围。

> 「全屏」是真的全屏：会把顶栏、状态栏**整体隐藏**（含「缠」字 logo），不给它开悬浮
> 例外，否则全屏的含义就不成立了。要用顶栏上的东西（含心法入口）先点「全屏」退出，
> 图标再缩也不该在全屏画面里留控件。

### 9.1 标记线：跨级别看同一个时间点

标记线记的是**时间戳**而不是 K 线索引，所以切到别的周期会按时间重新定位
（日线某天 → 30 分钟线落在当天第一根，周线落在那一周），跨级别对照时不用重新找位置。
颜色橙色 `#f0a020`，顶部带 `月/日` 小标签。

**操作入口有两个**（1.2.0 起，之前只有长按，太隐蔽）：

1. **图表右上角的悬浮按钮组**（不占任何布局高度）：

   | 按钮 | 作用 |
   |------|------|
   | `全屏` / `退出` | 切换全屏看图 |
   | `标记` | **进入取点模式**：按钮变「取消」、画布描橙边、底部提示「点图上的位置放标记」，**再点图上的任意位置**才落标记 |
   | `定位` | 把标记线平移到画面正中（有标记时才显示） |
   | `删除` | 清除标记线（有标记时才显示） |

2. **长按**画布某处 —— 直接在按住的位置落标记，省掉"先点按钮"这一步。

> 1.2.1 之前「标记」按钮是**直接在可视区正中**放一条 —— 那不是 bug 但很别扭：
> 用户要的是他点的那根，不是屏幕中心。现在按钮只负责进入待放置状态，
> 落点由接下来点在画布上的那一下决定（`touch.js` 的 tap → `CLMobile.tapMark`）。

点在价格轴（绘图区右侧）上也不会把标记甩到窗口外 —— 落点会 clamp 回可视窗口，
否则标记的时间戳落在窗口外，线就画不出来了（`mark.js` 的 `clampToWindow`）。

**换周期后会自动跳到标记处。** 这一步很关键：换数据后窗口会回到最新一段，
标记常常被甩到窗口外，而标记线对窗口外的情况是不画的 —— 没有自动跳转的话，
切完周期看上去就像"标记丢了"，还得自己拖半天找回去。

典型用法：日线上找到那个低点 → 按「标记」→ 点那个低点 → 切到 30 分钟线 →
自动定位到同一天 → 看内部结构。

---

### 9.2 全屏看图

横屏时控制区仍吃掉 105px / 345px 视口（30%）。全屏模式把顶栏和状态栏整个隐掉，
面板头压缩成只剩周期标签的一行，**再叠加原生沉浸**（连系统状态栏/导航栏一起隐藏）。

- **默认策略：竖屏非全屏，横屏自动全屏。**
- 手动切过之后**按方向记住偏好**：横屏手动退出全屏，以后横屏就不再自动全屏；竖屏不受影响。
- 周期标签保留 —— 否则"换级别看同一个时间点"没法操作了。

实测（小米 14，CSS px，真机物理旋转）：

| 方向 | 视口 | 常态：控制区 / 画布 | 全屏：控制区 / 画布 |
|------|------|-------------------|-------------------|
| 竖屏 | 400×835 → 沉浸 400×**851** | 181px / 626px | 39px / **802px**（94% 屏高） |
| 横屏 | 851×345 → 沉浸 851×**400** | 105px / 222px | 39px / **351px**（88% 屏高） |

横屏画布从 222px 涨到 351px，**+58%**；竖屏 +176px。

实现落在 `mobile/fullscreen.js` + `mobile.css` 的 `.cl-fullscreen`，
系统栏隐藏靠 `JsBridge.setImmersive()`（Android 11+ 原生 `insetsController`，没引 androidx）。

> **沉浸模式要求设备处于解锁状态。** Android 11+ 的
> `WindowInsetsController.hide()` 在窗口没有焦点时不生效（锁屏、被其他 App 盖住），
> 系统会把系统栏放回来 —— 这是系统行为，不是 App 的问题。
> 页面上表现为横屏全屏时视口是 851×345 而不是 851×400（少 55px）。
> 所以自动化测试在锁屏手机上量不到沉浸效果，得解锁后看。
> `fullscreen.js` 已经在 `onResume` 里补了一次隐藏，从后台切回来会自己恢复。

### 9.3 扫信号（周期可选）

抽屉工具区主行的「扫信号」给自选列表每只标的扫出**正在形成**的缠论买卖点，
结论以徽标落在列表行名称右侧：

| 徽标 | 含义 |
|------|------|
| `二买` 红底 | 已确认的买点（`confirmed`，右边已走够 3 根） |
| `二买` 绿底虚线边框 | 未确认 —— 分型右侧还可能被新数据修订，**别据此下单** |

| 操作 | 效果 |
|------|------|
| 点「扫信号」 | 按设置面板里的「扫描周期」扫一遍；30 分钟内扫过的自动跳过（省流量） |
| **长按「扫信号」** | 忽略缓存**强制重扫**（等价于插件的 Shift+点击，手机上没 Shift 键） |
| 设置面板 → 自选扫描 → 扫描周期 | 15m / 30m（默认）/ 60m / 日线 / 周线，切换后立即回显该周期上次的结果（零请求） |

每只只拉 200 根（看图要 800 根），并发 3；结果按 `周期|代码` 存进
`chrome.storage.local`（安卓端由 `bridge.js` 落到原生 `storeSet`），
**重开 App 直接显示上次结果，一次请求都不发**。扫描结束时用原生 Toast 播报结论。

> 只认「信号成立位 `readyK` 距最后一根 ≤ 10 根」的点，即**尾部正在形成**的那个。
> 更早的历史信号不在这里显示 —— 那是主图的活儿。

---

## 十、1.1.0 / 1.1.1 更新（真机反馈的三个问题）

| 问题 | 根因 | 修法 |
|------|------|------|
| 导入自选后列表只有代码没有名字 | 见「十一」—— `fetchName` 只有单源，主源一挂名字就永远补不上（网速问题只是表象） | 新增 `mobile/names.js`：MutationObserver 盯列表变化 + 6 轮定时重试，**不受插件那 40 条上限的限制**；`fetchName` 补上 searchapi / 腾讯两条备源（见十一）；补到名字后直接改内存里同一个对象引用并写回存储，重启不丢 |
| 想看跨周期的对比 | — | 新增 `mobile/mark.js`：长按落标记线，按时间戳跨周期保持 |
| 横屏上下占太多、图看不全 | 横屏仍用竖屏那套高度 | `mobile.css` 加横屏媒体查询：顶栏 36px、面板头 47px、状态栏压到 1 行，控制区合计 181px → **105px**，图表 212px → **296px** |

同一版里还顺手修了：状态栏文案（去掉「三图」这类 PC 版描述）、顶栏「缠」图标、
记住上次标的（后台被系统回收后回到原股票）。

**1.1.1**（versionCode 3）：release 包也开 WebView 远程调试，
彻底摆脱"想调试就得装 debug 包"的死循环。
**1.2.2**（versionCode 8）把这个口子改成默认关、按需开 —— 常开的风险见「五、2」。

---

## 十一、1.1.2 / 1.1.3 网络层加固（真机验证时挖出来的真根因）

装上 1.1.1 复验时，26 只自选**一只名字都没补上**，抓日志看到：

```
W ChanLens: httpGet failed: unexpected end of stream on https://push2.eastmoney.com/...
```

顺着查下去，问题比"重试不够"严重得多 —— 用 curl 和真 Chrome 交叉验证：

| 接口 | 电脑直连 | 手机 | 说明 |
|------|---------|------|------|
| `push2.eastmoney.com`（行情/名称） | ✗ Empty reply | ✗ | 东财这个主机整段不可达 |
| `push2his.eastmoney.com`（K 线） | ✗ | ✗ | 同上 |
| `quote.eastmoney.com` | ✓ | ✓ | 东财别的域名是好的 |
| `searchapi.eastmoney.com` | ✓ | ✓ | **可作名称备源 1** |
| `quotes.sina.cn`（K 线） | ✓ | ✓ | **插件自带的新浪降级源** |
| `qt.gtimg.cn`（腾讯行情） | ✓ | ✓ | **可作名称备源 2** |

结论：**不是 App 的问题，是东财 push2 系主机在当前网络下整段不可达**。
`push2his` 挂了图表还能靠插件的「东财 → 新浪」降级出图，
但 `fetchName` 是单源，所以名字永远补不上 —— 这才是"只有代码没有名字"的**真正根因**，
和网络快慢无关。

### 1.1.2：原生层统一重试 + 控制并发（`JsBridge.kt`）

```kotlin
DEFAULT_RETRY = 2        // 失败重试 2 次，退避 300/900/1800ms
MAX_INFLIGHT  = 6        // 同时在跑的请求数上限，超了排队放行
if (attempt > 0) builder.header("Connection", "close")   // 重试时强制换新连接
```

三个设计点：

- **重试必须放在原生层**。这类失败发生在请求已发出之后，OkHttp 自己的
  `retryOnConnectionFailure` 不会兜；放 JS 层则每种请求都要各写一遍。
- **`Connection: close`**：失败常发生在复用那条半死的 keep-alive 连接上，重试要换新连接。
- **并发限流**：批量导入会一口气发几十个请求，CDN 会把这种突发当爬虫。
  用 `Handler.postDelayed` 排队而不是阻塞 —— `@JavascriptInterface` 跑在专用线程上，
  阻塞它会连带卡住 `storeGet` 等所有 JS→原生 调用。

### 1.1.3：`fetchName` 补上降级链（`patch.js`）

插件里 `fetchKline` 早就是「东财 → 新浪」，`fetchName` 却是单源。补齐为：

```
push2（主） → searchapi（东财搜索联想接口，返回结构里就带 Name） → qt.gtimg.cn（腾讯）
```

腾讯接口声明 `Content-Type: text/html; charset=GBK`，**OkHttp 会按声明解码**，
所以中文不会乱码（桥回传 JS 时已经是 UTF-8），不用额外做 GBK 转换。

### 1.2.0：标记线的可见入口 + 全屏看图

真机反馈的两个问题，都不是"功能没做"，而是**做了但用户够不着**：

| 反馈 | 实际情况 | 修法 |
|------|---------|------|
| 「标记线功能现在有了吗？没看到加或删标记的办法」 | 功能是完整的（长按放置、再长按清除），但入口只有 420ms 长按这一个隐藏手势，没有任何可见按钮 | 图表右上角加悬浮按钮组：`标记 / 定位 / 删除 / 全屏`，长按作为精确入口保留 |
| 「横屏还是大量屏幕浪费，能不能全屏；竖屏默认非全屏，横屏默认全屏」 | 横屏控制区仍吃掉 105px / 345px（30%） | 全屏模式隐掉顶栏与状态栏、面板头压成一行周期条；再叠加原生沉浸隐藏系统栏 |

**教训：功能靠"用户猜手势"才能触发，就等于没做。** 详见文档下面的「踩坑备忘」。

三个关键实现点：

1. **悬浮按钮组不占布局高度**（`position: fixed`，z-index 850 低于抽屉遮罩 880）。
   塞进顶栏是不行的：横屏顶栏只有 38px 高，竖屏还要让位给搜索框。
2. **换周期后自动跳到标记处**（`mark.js` 的 `setData` 里）。换数据后窗口会回到
   最新一段，标记常被甩到窗口外 —— 而标记线对窗口外的位置是**不画**的，
   不自动跳转的话，用户切完周期看上去就像"标记丢了"。
3. **横屏时按钮横排到面板头右侧**（那行右边本来就空着），竖屏才竖排。
   竖屏 400px 宽放不下「标的名 + 8 个周期标签 + 4 个按钮」。

---

### 1.2.1：标记要落在手指点的那根，不是屏幕中点

| 反馈 | 实际情况 | 修法 |
|------|---------|------|
| 「标记的不是我点选的位置，而是屏幕的中点」 | 不是 bug，是设计错了：按钮调的是 `markCenter()`，直接在可视区正中放一条。用户要的是他点的那根 | 按钮改成**只进入取点模式**（`armMark`），落点由接下来点在画布上的那一下决定；按钮变「取消」+ 画布描橙边 + 底部提示条，12 秒无操作自动退出 |

顺手修的老问题：`touch.js` 判断"是平移还是长按"用的是**逐帧累加位移**，
手指在原处 ±3px 微抖几下就过阈值，长按被判成平移 —— 真机上表现为
"长按放不出标记"。改成取**离按下点的最大偏离**（拖动是单向的，一样能立刻识别）。

### 1.3.0：同步插件的自选股分类 + 实时涨跌幅

插件侧两个提交（`stock categories` / `realtime refresh prices`）动了
`app/app.js`、`app/app.css`、`core/market.js` —— 前两个和最后一个都在
`sync_web.py` 的同步清单里，所以核心逻辑一行不用改，同步即得。

**两个功能的移动端成本差很多**，这是这次最值得记的一点：

| 功能 | 移动端要做什么 | 为什么 |
|------|--------------|--------|
| 实时涨跌幅 | **零改动** | 新接口 `CLMarket.fetchQuotes()` 用的是 `fetch`，而 `mobile/bridge.js` 早就把 `window.fetch` 接管到原生 OkHttp 了，跨域问题自动解决；列表渲染和配色（`.pc.up` 红 / `.pc.down` 绿）也在同步过来的 `app.js`/`app.css` 里 |
| 自选股分类 | **要补骨架 + 补交互** | ① 插件 `app.html` 新增的元素（`#catBtn` `#catModal` `#importCat`）不在同步范围，手机骨架是手写的 `index.html`；② 分类的增删改**只有 `contextmenu`（右键）入口**，手机没有右键 |

分类在手机上的处理：

- `index.html` 照抄插件那几个结构性元素（class 一致，让 `app.css` 直接生效），
  并补上 `#ctxMenu` —— 右键菜单容器手机端**一直就没有**，之前没有触发路径所以没暴露，
  加上长按映射的那一刻就会崩。
- 新增 `mobile/cats.js`：**把长按映射成 `contextmenu` 事件**。
  之所以不改 `app.js`：它是同步过来的插件源码，改了下次同步就被覆盖；
  而 `app.js` 已经在 `li` / 分组头上绑好了 `contextmenu` 监听，
  往那个位置派发一个同类型 `MouseEvent`，原逻辑原样跑。
  长按 500ms 触发、移动超过 10px 视为滚动、触发后 600ms 内的 click 吞掉（否则会顺手切标的）。

顺手修的一个**上游 CSS 坑**（插件里同样存在）：

```css
/* app/app.css */
.app-list li { display: flex; flex-direction: column; gap: 2px; }  /* 给普通项的"名称/代码"两行用 */
.app-list .grp { display: flex; align-items: center; gap: 5px; }   /* 没写 flex-direction */
```

`.app-list .grp` 特异性更高，赢了 `display`，但**没覆盖 `flex-direction`**，
于是分组头从 `.app-list li` 继承了 `column` —— 手机竖屏下箭头被挤到名字上面、
整块撑成三层（实测 76px 高，正常应为 34px）。在 `mobile.css` 里用
`.cl-mobile .app-list li.grp` 盖掉（改插件源码会被同步覆盖）。

**向后兼容**：分类只是给每只自选多了一个 `cat` 字段，旧的没有 `cat` 就落到「未分类」，
`watchlist` 仍然是数组（`ChanLensApp.watchlist()` 契约没变，`names.js` 的补名逻辑不受影响）。

### 1.3.1：抽屉工具区压成一行 + 超过 4 个自动收进「更多」

真机截图（左）暴露出抽屉里的四个操作按钮**又大又换行**：

- 按钮沿用了 PC 的 `font-size: 13px / padding: 7px 10px / min-height: 34px`，
  在 78%（最多 300px）宽的抽屉里，"批量删除"被挤到第二行，白占一层竖向空间；
- 抽屉本身只有一行预算 —— 多占一行就是少看两只自选。

改法（`mobile/mobile.css`）：

```css
.mb-side-tools { flex-wrap: nowrap; align-items: stretch; gap: 5px; padding: 6px 8px; }
.mb-side-tools > .cl-btn,
.mb-side-tools > .app-side-add {
  display: inline-flex; flex: 1 1 0; min-width: 0;
  align-items: center; justify-content: center; white-space: nowrap;
  font-size: 12px; padding: 4px 3px; min-height: 30px;
}
```

**一律等分**（`flex: 1 1 0`）而不是按内容宽度排：四个槽位宽度恒定，
按钮文字再多也不会把别人挤下去，天然满足"永远一行"。
子选择器 `>` 是刻意的 —— 后代选择器会把「更多」浮层里的按钮一起改掉。

**可扩展性由 `ui.js` 的 `layoutTools()` 兜底**，不靠人工数：

| 按钮个数 | 布局 |
|---------|------|
| ≤ 4 | 全部平铺，一行 |
| > 4 | 前 3 个平铺，第 4 槽位换成「更多」，其余在它下方的浮层里 |

以后加功能只需往 `boot()` 里那个 id 数组追加，不用碰布局代码。
浮层的关闭条件写了两条：点浮层内任意项、点浮层外任意处。

回归用例（`smoke.js` §16，已固化为断言）：

```
[ok] 工具区 4 个按钮同在一行（行高 53px，最窄 67px）
[ok] 超过 4 个自动收进「更多」：+ 自选 | 批量导入 | + 分类 | 更多 → 浮层 批量删除、新功能1、新功能2
```

第二条用例会临时造两个假按钮触发收纳、点开/收起浮层验完，**再还原**，
避免污染后面的截图；`CLMobile.layoutTools` 因此被导出（仅测试用）。
（1.4.0 把主行的「+ 分类」换成「扫信号」后，第二行输出变成
`+ 自选 | 批量导入 | 扫信号 | 更多 → 浮层 + 分类、批量删除、新功能1、新功能2`。）

---

### 1.4.0：同步插件的「信号扫描（周期可选）」

插件新增 `core/scanner.js` —— 给自选列表每只标的扫出「正在形成」的缠论买卖点，
结果以徽标落在列表行右侧（未确认的画虚线边框）。本次把它接进 App。

**同步清单**（`tools/sync_web.py` 的 `FILES` 里新增一行 `core/scanner.js`）：
`core/scanner.js`(新) + `app/app.js` + `ui/panel.js`(扫描周期设置项) + `app/app.css`(徽标样式)。

**按钮位次调整**（`mobile/ui.js` 的 `boot()`）：

| 位置 | 之前 | 现在 |
|------|------|------|
| 工具区主行 | + 自选 / 批量导入 / + 分类 / 更多 | + 自选 / 批量导入 / **扫信号** / 更多 |
| 「更多」浮层 | 批量删除 | **+ 分类 / 批量删除** |

即「扫信号」顶替了「+ 分类」的主行位置，分类入口退到「更多」——
这正好是 1.3.1 那套收纳机制设计时的预期用法，一行代码都没改布局逻辑。

**三处手机端专属适配**（都在 `mobile/`，不碰同步来的插件源码）：

1. **长按 = 强制重扫**。插件的强制重扫是「Shift+点击」，手机没有 Shift 键。
   `ui.js` 的 `bindScanForce()` 用 500ms 长按映射，并吞掉长按后浏览器补发的
   `click`（否则等于又扫一次非强制的）。
2. **结果用原生 Toast 播报**。扫描进度与结论都写在参数面板的 `.cl-status` 里，
   而手机上那个面板平时是收起的 —— 不播报用户只能盯着列表猜。
   用 `MutationObserver` 盯按钮文案：`扫描中…` → `扫信号` 即一次扫描结束。
3. **徽标放大一档**（`mobile/mobile.css`：11px / 行高 1.6 / `margin-left: 8px`），
   插件里是 10px 紧贴右端，配上手机 14px 的名称字号会小到看不见。

**持久化怎么落地的**：`scanner.js` 把结果写进 `chrome.storage.local`
（键 `chanlens.scan.v1`，按 `周期|代码` 分桶）。安卓 WebView 里没有这个 API，
但 `mobile/bridge.js` 早已伪造了 `chrome.storage.local/sync`，
接到原生的 `storeGet` / `storeSet`（`JsBridge.kt`）—— **零改动可用**。
不落地的话每次开 App 都要重扫一遍，纯浪费流量。

**回归用例**（`smoke.js`，新增 6 条，总数 78 → 88，全部通过）：

```
[ok] 扫信号后每行带徽标: 贵州茅台[二卖] 贵州茅台[二卖] …
[ok] 徽标文案 = 「级别+买/卖」，买红卖绿类已上: 0 买 / 4 卖
[ok] 结果已持久化到 chanlens.scan.v1（4 个标的）: daily|600519, daily|000001 …
[ok] 二次扫描全部命中缓存（新增 0 个请求，首次 4 个）
[ok] 长按 = 强制重扫（跳过项归零）: 扫描完成（daily · 每只 200 根）：共 4 只，其中 4 只有信号。
[ok] 扫描结论用原生 Toast 播报
```

写这组用例时踩到两个坑，都值得记：

1. **mock 必须给扫描单独一份报文**。`scanner.pickSignal` 只认「信号成立位
   `readyK` 距最后一根 ≤ `maxLag`(10)」的点，而整个 fixture（800 根日线）最后
   一个点 lag=24，天然在窗口外 —— 不加处理的话每只都扫出 `none`，徽标渲染这条
   链路根本测不到。做法是按 URL 里的 `lmt=200`（scanner 与主图唯一可区分的地方）
   分流，返回截到 786 根的那份（末尾正好是 卖2 lag=10）。
2. **不能拿网络请求数当「是否重扫」的判据**。`content/datasource.js` 里还有一层
   45 秒的内存缓存（key = `code|period|limit|adjust`），强制重扫时它照样命中、
   一个请求都不发。改成看状态栏文案里有没有「缓存跳过 N 只」才准。

---

## 十二、1.5.0：缠论 K 线 / 心法 / 默认周期（插件第五轮迭代）

插件端一口气改了五处，全部同步进 App：

| 插件改动 | 同步方式 | 安卓端额外要做的 |
|----------|----------|------------------|
| 新增「缠论 K 线」（`chart/mergedview.js`） | `sync_web.py` 清单加一行 + `index.html` 引入 | 无（纯显示层） |
| 修 bug：买卖点基于线段的开关失效 | `core/chan.js` 覆盖同步 | 无 |
| 默认扫描周期 30m → 日线 | `core/scanner.js` + `app/app.js` + `ui/panel.js` | 无（迁移逻辑走 `chrome.storage.sync`，桥接已通） |
| 去掉双击复位 | `chart/renderer.js` + `app/app.js` | `mobile/patch.js` 文案映射要跟进 |
| 新增「缠论心法」弹层 | `app/app.js` + `app/app.css` | `index.html` 补 DOM + `mobile.css` 手机排版 |

### 1. 缠论 K 线（显示层变换，判定结果一个字节不改）

`CLMergedView.build(klines, res)` 把引擎已经算好的包含处理序列（merged），
变换成一份「能直接交给 renderer 画」的 K 线 + 结果副本：

- 每根缠论 K 线 = 合并区间**首根开盘 + 末根收盘**，高低取合并后的 `[low, high]`
- 成交量/成交额取区间之和；MACD 按区间末根采样
- 所有结构下标（`_k` / `mi` / `startK` / `endK` / `targetK` / `readyK`）重映射到新下标

因为开收盘是拼凑出来的，渲染层做了专门分支：只画 `[low, high]` 的**区间柱**
（无影线、无红绿），量柱统一中性色，光标提示改成「缠论K线 区间 x ~ y（合并 N 根原始K）」。

**为什么不会引入未来函数**：`build()` 只做下标重映射，`analyze()` 的结果原样搬运；
冒烟断言直接对比切换前后 `笔/段/中枢/点` 四个计数必须完全相等。

### 2. 买卖点开关的 bug（真根因）

旧代码：

```js
var pointParts = opts.pointsOnSegs ? parts : bis.map(...);   // parts 来自 zsSource
```

`parts` 是按 `zsSource` 选的（`'bi'` → 笔 / 其他 → 线段）。所以当 `zsSource='bi'`
时，两个分支**都落到笔上**——「买卖点基于线段」这个开关形同虚设。新代码把两个源彻底
解耦：中枢看 `zsSource`，背驰/买卖点只认 `pointsOnSegs`。

同时默认值 `pointsOnSegs` 从 `true` 改成 `false`（默认基于笔，灵敏也更杂）。

> ⚠️ **一个已知遗留，装完请确认一眼**：`ui/panel.js` 的 `load()` 是
> 「全量默认值 + `Object.assign(saved.params)`」。你如果在**旧版 App 上改过任何设置**
> （换周期、切显示开关都算），全量 params 就已经落盘、里面 `pointsOnSegs` 是旧的 `true`。
> 这种情况下升级后**这项仍会显示「开」** —— 但逻辑已经修好了，手动关一次即可，
> 关掉就是真的走笔分支了。插件端的 `scanPeriod` 有一次性迁移，`pointsOnSegs` 没有。

### 3. 默认扫描周期改日线

`SCAN.period` / `scanner.js` 默认值 / `panel.js` 的 `scanPeriod` 一起改成 `daily`。
插件里配了一次性迁移：旧配置如果是 `30m` 且没手动迁移过，自动改 `daily` 并写回。
手机上这条迁移走 `chrome.storage.sync` → 原生 `storeGet/storeSet`，链路已通。

### 4. 去掉双击复位

`renderer.js` 删掉了 canvas 的 `dblclick` 复位，`app.js` 状态栏文案同步去掉。
手机端不受影响（`touch.js` 的双击一直是「全览」，不是复位），但 `mobile/patch.js`
里那条状态栏文案映射必须跟着改，否则手机上会露出 PC 话术：

```js
// 新文案（原文案变了就要跟着改，否则映射静默失效）
['滚轮缩放 · 拖拽平移 · 「全览」看全部 · 三图联动按同比缩放 · 数据来源',
 '单指平移 · 双指缩放 · 单击读数 · 长按标记 · 来源'],
```

旧文案那条保留当兜底，将来改回去也不会立刻露馅。

### 5. 缠论心法（点顶栏「缠」字）

插件里就是 `#logoBtn` + `#mantraModal` 的一对一绑定，安卓端要补的是**那 62 行 DOM**
（`index.html` 手写骨架，不在同步清单里）。用脚本从 `app.html` 原文提取搬运，
避免手抄漏字符。

手机端排版专门处理了三件事：

1. 弹层吃满屏宽（只留 24px 边距），高度留到 88vh
2. 正文字号 12.5px → **14px** —— 这是要反复读的纪律清单，看清比多塞几行重要
3. 心法里那张三列表格缩到 11.5px；`.app-mantra-body` 本身 `overflow:auto`，
   实在塞不下可以横向滚

另外把 `#mantraClose` 撑到 42px 高、独占一行（`flex-wrap` 拆行），拇指一勾就走；
竖屏的「缠」logo 从 24px 放大到 30px 并补了 `:active` 反馈（触屏没有 hover）。
最初**横屏把 logo 整个隐藏**给搜索框让位，导致横屏没有心法入口；1.5.1 已改回
（缩到 26px，搜索框让出 10px，横屏宽度本就充裕）。注意**全屏状态下顶栏整体隐藏**，
那是真全屏、不给它开例外，要用心法先退出全屏。

> 小提示：缠论 K 线是显示层压缩，标记线按**时间**锚定（`mark.js` 用 `_t`），
> 所以切到缠论 K 线时标记会落到「合并区间首根」那根上，日期文字也变成区间起点。
> 判定没错，只是横坐标语义变了。

### 回归用例（`smoke.js` §17，新增 7 条，总数 88 → 95，全部通过）

```
[ok] 点「缠」打开心法：5 段 / 出场五层 5 行 / 四条禁令 4 条
[ok] 心法弹层适配手机版（390x832 未溢出，正文可滚 14px，「知道了」高 42px）
[ok] 关闭心法两条路都通：「知道了」按钮 + 点遮罩
[ok] 参数面板出现「K 线形态」，默认普通 K 线：raw / merged
[ok] 缠论 K 线：800 根合并成 610 根，笔/段/中枢/点完全不变（118/18/13/15）
[ok] 「买卖点基于线段」默认关（＝买卖点基于笔）
[ok] 开关可切换且走的确实是 segs 分支（切换后重算正常）
```

插件端 `tests/test_chan.js` 同步跑过：**41 通过 / 0 失败**。

> 踩坑记录：心法那条用例跑完忘了收参数抽屉，`.cl-scrim` 遮罩留在页面上，
> §18 的截图点击被它挡住、Playwright 直接超时。**开过抽屉的分节要在末尾显式收干净**，
> 这类失败与业务逻辑无关，纯测试卫生问题。

---

## 十三、1.5.1：取消双击全览 + 横屏找回心法入口

两处都是手机端专属，插件源码一行没动。

### 1. 取消「双击 = 全览」

`mobile/touch.js` 里那条分支是 1.1 时代加的，理由是"手机上没有滚轮，给个快捷全览"。
实际用起来是**误触源**：看图时手指轻点很频繁（单点开十字光标读数就要点两下），
两次轻点落在 320ms 内就被判成双击，一下把刚拉好的区间弹回全览。

改法很直接 —— 删掉整个双击分支（连同 `DBL_MS`、`lastTapAt` 两个状态），
单击回到它本来的职责：**在落点开关十字光标**。全览交给顶栏「全览」按钮。

顺带把 `patch.js` 的状态栏文案映射改掉，否则底部还会教用户"双击全览"：

```js
'单指平移 · 双指缩放 · 单击读数 · 长按标记 · 来源'
```

### 2. 横屏找回「缠」字入口

原来横屏是 `.cl-mobile .app-logo { display: none; }`，理由是给搜索框让位。
但它是心法的**唯一**入口。横屏宽度 800dp 起，缩到 26px 完全够：

```css
.cl-mobile .app-logo { width: 26px; height: 26px; font-size: 13px; }
.cl-mobile .app-search { flex: 0 1 190px; }   /* 让出 10px */
```

另外横屏下心法弹层原本会拉满 844px 宽（一行五十几个字，读纪律清单串行），
补了 `max-width: 620px` 居中收窄（实测 644px）。

**关于全屏**：一开始考虑过"全屏时把 logo 缩小挪个角落"或"浮一个小‘缠’字"，
最后作罢 —— 全屏就是把控制区整体让给画布，留一堆小控件等于全屏没什么用。
要用顶栏的东西先点「全屏」退出，这个取舍写进了 README 第 9 节。

### 回归用例（`smoke.js` §18，新增 4 条，95 → 99，全部通过）

```
[ok] 双击不再全览（区间保持 639-799，不是全览 0-799）
[ok] 「全览」按钮仍然有效（-> 0-799）
[ok] 横屏非全屏时顶栏保留「缠」logo（26×26，仍在顶栏内）
[ok] 横屏能打开并关掉心法（弹层宽 644px：未横向溢出，也未拉成一长条）
```

第二条是防"删顺手了"—— 验证取消双击的同时按钮通道没坏。

---

## 十四、1.5.2：单击纵轴价格 / 重置参数双图 bug / 数据源选择

三件事里有一件是真 bug，另外两件是功能。**全部改在上游插件源码**（`core/market.js`、
`ui/panel.js`、`app/app.js`、`chart/renderer.js`、`content/datasource.js`、
`background/service_worker.js`），再 `sync_web.py` 同步进 App —— 两端只维护一份。

### 1. 单击时在价格轴上标出该点的价位

`drawCrosshair` 原本只画十字虚线 + 一个信息条（那根 K 线的开高低收）。
问题是**手指的 y 未必落在 K 线实体上**，用户问的是「我指的这个高度值多少钱」，
所以补了纵轴读数：横线所在的价位直接做成高亮标签贴在右侧价格轴上，盖住被指到的
那格刻度（跟行情软件一个习惯）。

```js
var pTag = fmtPrice(this.yPrice(this.cross.y));   // yPrice 早就有了，只是没人用
ctx.fillRect(L.right + 2, pTagY, pTagW, 15);
```

冒烟里是**像素级**验证的：落点取色必须等于标签底色 `#2b6cb0`（43,108,176），
光断言「代码里有这段」不算数。

### 2. 点「重置参数」会多出两张空图（真 bug）

根因在 `ui/panel.js`：

```js
resetState: function () {
  state = defaultState(); saveState(state);
  buildTabs(); buildSide();
  rebuildCharts(3);          // ← 写死 3
}
```

`options.chartCount` 是可配的（安卓壳在 `mobile/patch.js` 里配成 1 图），
偏偏这一处写死 3，于是重置后主区被建成 3 个图位、`state.levels` 又是
`['daily','30m','']`，画面上就冒出「日线 + 30 分」两张图，第三格空着 ——
正是你截图里的样子。改成 `rebuildCharts(options.chartCount || 3)` 即好。

顺带修了同一动作的第二个洞：`app.js` 的 `reset` 分支原本只有
`panel.resetState(); datasets={}; rebuild();`，**没走 `onParamChange`**，
于是「数据源 / 扫描周期」这类不在引擎里的开关会停在被重置前的值
（重置完数据源还指着腾讯）。现在 reset 后按新参数重新应用一遍。

### 3. 设置末尾新增「数据源」

原本是写死的「东财 → 失败切新浪」，不可选。现在：

| 选项 | 行为 |
|------|------|
| **自动（默认）** | 东财优先，失败切新浪 —— **与原来完全一致**，备用源不参与 |
| 东方财富 / 新浪财经 / 腾讯财经 | 选中的源优先，仍失败会自动往自动链降级（宁可给数据，也别因为单源抖动整个打不开图） |

- 新增 **腾讯财经**备源（第三个源）：日/周/月走 `fqkline`（`qfq` 前复权），分钟走
  `mkline`。实测 1m/5m/30m/日/周/月六档全部解析正确，且末 30 根与东财**时间、收盘逐根一致**。
  - 踩坑：两个接口的时间格式不一样，`fqkline` 给 `2026-09-24`，`mkline` 给 `202609241500`。
    一开始按紧凑格式统一切片，日/周/月全切成了乱码（`2026--0-9-`）。**别一律按紧凑切**。
  - 另一个坑：`web.ifzq.gtimg.cn` 换成 `ifzq.gtimg.cn` 才稳定（分钟线接口）。
- 换源必须让缓存失效：`content/datasource.js` 的 45 秒内存缓存 key 里加上了当前源，
  后台 service worker 的缓存 key 同理 —— 否则切完源 45 秒内还会拿到上一个源的数据，
  状态栏「来源」与实际内容不符。
- 后台的 `CLMarket` 是**独立实例**，页面上改的源不会自动同步过去，所以
  `CL_FETCH_KLINE` 消息里显式带上了 `source`。
- 状态栏「来源」改用 `CLMarket.sourceLabel()`，不再写死二选一，直接显示实际拿到数据的那一个。

### 回归用例（`smoke.js` §19，新增 5 条，99 → 104，全部通过）

```
[ok] 单击后纵轴上出现该点价格标签（y=1262.63，标签底色 px=43,108,176）
[ok] 设置末尾出现「数据源」：默认自动，可选 auto/eastmoney/sina/tencent（分组「数据」）
[ok] 切到腾讯后真的走腾讯取数（2 个请求，来源显示「腾讯财经」）
[ok] 重置参数后仍然只有 1 张图（canvas=1，行=1）
[ok] 重置参数把数据源也带回默认「自动」（来源 东方财富）
```

> 后两条是这次最有价值的用例：**「重置参数」这种一次性动作最容易漏掉「同步非引擎参数」**，
> 靠人眼几乎发现不了（图能画、不报错，只是来源没换回去）。截图 `tools/smoke_cross.png`
> 是单击读数的实拍（右侧蓝色 `1221.1` 就是纵轴价位标签）。


---

## 十五、真机验收记录（小米 14 / HyperOS 1.0 / Android 14）

用 `tools/devtools_eval.js` 在真机上直接跑断言，不靠肉眼看：

| 验证项 | 方法 | 结果 |
|--------|------|------|
| 安装 | `adb install` | 1.1.3 versionCode=5，`flags` 里无 DEBUGGABLE |
| 自选名称补全 | 注入 26 只**名称留空**的 ETF，先复现原问题 | 补名前 **26/26 无名** → 补名后 **26/26 有名字** |
| 走的是备源 | logcat | `名称走备源 512880 -> 证券ETF国泰（主源失败: unexpected end of stream）` |
| K 线渲染 | DOM 查询 | `v.klines.length = 800`，可视窗口 639–799（东财挂，走的新浪源） |
| 标记线放置 | `CLMobile.markAt()` | 落在 2026-05-28，画布橙色像素 10479 |
| 标记线跨周期 | 点「周线」 | 时间戳不变，周线 517 根，橙色像素 10543 |
| 冷启动持久化 | `am force-stop` 后重启 | 标的记住 512880、自选 26 只全带名字、标记线仍在 |
| 横屏布局（真机） | `tools/measure_device.js` + 物理旋转 | 视口 851×345 / orientation=landscape，控制区 **105px**、画布 **843×222**，drawing buffer 2529×666（正好 3× DPR，无拉伸） |
| 横屏 CSS 是否生效 | `.app-logo` 计算样式 | `display: none`，周期标签 `offsetTop` 只有 1 行 —— 横屏媒体查询确实命中 |

**1.2.0 的复验**（`tools/acceptance.js` 一把跑完）：

| 验证项 | 结果 |
|--------|------|
| 装机版本 | 1.2.0 / versionCode=6 |
| 悬浮按钮组 | 4 个按钮 `full / mark / goto / del` 就位；无标记时只显示前两个 |
| 点「标记」 | 落到可视区中心并画出橙线；「定位 / 删除」自动出现（1.2.1 起改为取点模式，见下） |
| 点「定位」 | 先把窗口故意挪到别处（标记 `visibleAfterPan=false`）→ 点完回到窗口正中（`offCenter=0%`）|
| 点「删除」 | 标记清掉，按钮自动收起 |
| 竖屏全屏 | 视口 400×835 → 400×**851**（沉浸），画布 626px → **802px**（94% 屏高）|
| 横屏全屏 | 视口 851×345 → 851×**400**（沉浸），画布 222px → **351px**（+58%）|
| 全屏自动重算 | `setFullscreen()` 后画布立即可读新高度（802 ↔ 626 双向都对）|
| 绘制缓冲区 | 2406 = 802×3，跟着重建，不是拉伸 |

**1.2.1 的复验**（同一脚本，标记那节换成"取点"路径）：

| 验证项 | 结果 |
|--------|------|
| 装机版本 | 1.2.1 / versionCode=7 |
| 点「标记」 | `armed=true`、按钮变「取消」、底部提示条出现，**`getMark()` 仍是 null**（没有自己标在中心）|
| 在画布 30% 处点一下 | `tapX=101` / `markX=101`，**偏差 0.4px**；`notCenter=true`（中心时间戳 1779897600000 ≠ 实际 1775664000000）|
| 换到 70% 再点 | 时间戳跟着换，落点偏差同为 0.4px |
| 点「定位」 | 窗口故意挪走后 `visibleAfterPan=false` → 点完 `offCenter=0%` |

**1.2.2 的复验**（调试开关改为默认关、按需开）：

| 验证项 | 方法 | 结果 |
|--------|------|------|
| 装的是不是 release | `aapt2 dump badging` | 无 `application-debuggable` 标志 → manifest 里 `debuggable=false`；签名用自己的 `chanlens.jks` |
| 默认状态 | `--debug-off` 后连 CDP | **连不上**（`fetch failed`），并提示先跑 `--debug-on` |
| 打开后 | `--debug-on` | 广播被 `DebugReceiver` 收到（logcat `webview CDP = true`），重启后 1s 连通 |
| 再关掉 | `--debug-off` | 又连不上 —— 开/关可往返，且状态记在 SharedPreferences 里跨启动保持 |
| 功能无回归 | `tools/acceptance.js` | K 线日/周线、名称反查 2/2、标记线 `markX=101`、全屏 802/351 全部照旧 |

**1.3.0 的复验**（同步插件的自选股分类 + 实时涨跌幅）：

本地已全绿（`check_web` 全部通过 / `smoke` 78 项 / `measure` 四组数据不变），
新增的 11 项断言覆盖：

| 验证项 | 结果 |
|--------|------|
| 导入弹层的分类下拉 | `未分类（1）` —— 数据灌对了 |
| 批量导入 | 自选 4 只，列表渲染 4 行 |
| 涨跌幅 | `600519 +1.23% / 000001 -0.88% / 300750 +2.71% / 512880 +0.46%` |
| 涨红跌绿 | 3 涨 / 1 跌，class `up` / `down` 正确 |
| 点「+ 分类」 | 命名弹层弹出 → 输入 → 分组头出现「核心池」 |
| 长按列表项 | 菜单：`移动到「核心池」｜新建分类并移入…｜从自选中删除` |
| 走菜单移动 | `未分类/000001 未分类/300750 未分类/512880 核心池/600519` |
| 长按分组头 | 菜单：`新建分类…｜「未分类」不可改名/删除｜折叠｜设为默认落点` |
| 分组头横排 | `flex-direction: row`、箭头与名字同行、高 34px（修前 76px） |

> **真机复验还没做完**：装包时设备从 adb 掉线（`adb devices` 为空，重启 adb server 也没回来）。
> 重新插线后要补的第一步是**确认 26 只旧自选全部落在「未分类」** ——
> 它们都没有 `cat` 字段，这是分类向后兼容的关键验证点。

> **沉浸模式只在设备解锁时生效。** 锁屏状态下 Activity 没有窗口焦点，
> Android 11+ 的 `hide()` 会被系统忽略（`dumpsys` 里 `focused=false`）。
> 上表竖屏/横屏的沉浸读数都是解锁状态下量的；锁屏时视口停在 835/345。

横屏真机数据的由来（踩过的坑）：

- 息屏时 `cmd window user-rotation lock 1` 不生效，`mCurrentRotation` 卡在 `ROTATION_0`；
  必须先 `input keyevent 26` 唤醒，再 `settings put system accelerometer_rotation 0`
  + `cmd window user-rotation lock 1`，屏幕才会真的转。
- `Emulation.setDeviceMetricsOverride` 改视口能让 `matchMedia('(orientation: landscape)')`
  变 true、横屏 CSS 生效，但那只证明 CSS 逻辑，不是真实屏幕。上面这一行是**物理旋转**后的读数。
- 截图：`dist/shots/landscape-normal.png`（横屏常态，价格轴 5 个刻度全可见）
  与 `dist/shots/landscape-fullscreen.png`（横屏全屏，系统栏也隐藏）。
- 验证完记得还原：`accelerometer_rotation=1`、`user_rotation=0`。

---

## 十六、真机调试：不装桌面 Chrome 也能在设备上跑 JS

`tools/devtools_eval.js` —— adb forward + CDP，直接在真机 WebView 里求值：

```bash
node tools/devtools_eval.js fwd                       # 建立转发，列出可调试页面
node tools/devtools_eval.js "CLMobile.getMark()"      # 求值
node tools/devtools_eval.js --file check.js           # 跑一个 js 文件
node tools/devtools_eval.js --cdp Emulation.setDeviceMetricsOverride '{"width":900,"height":400}'
node tools/devtools_eval.js --tap 373 107           # 真机上点一下（CSS 视口坐标）
node tools/devtools_eval.js --tap 200 400 600       # 按住 600ms（>420 就是长按）
node tools/devtools_eval.js --debug-on              # 打开 App 的调试口并重启（release 默认关）
node tools/devtools_eval.js --debug-off             # 关掉
```

Release 包默认连不上是正常的 —— 先跑一次 `--debug-on`（状态记在 SharedPreferences，
开一次一直有效）。连不上时脚本会直接告诉你该跑哪条命令。
用 Node 21+ 自带的全局 `WebSocket` 连 CDP，不引任何依赖。

两个封装好的脚本（都在真机上跑，不是本地模拟）：

```bash
node tools/measure_device.js          # 竖屏/横屏布局测量（含 CDP 视口覆盖对比）
node tools/devtools_eval.js --file tools/acceptance.js
                                      # 一次跑完：数据源 / 名称 / 悬浮按钮 / 标记线 / 全屏
```

`acceptance.js` 覆盖的调用（改完代码直接跑这个最省事）：

```js
await CLMarket.fetchKline('512880', 'day', 300, 1);   // 注意签名是 (code, period, limit, adjust)
await CLMarket.fetchName('512880')     // → { code, name, price, pct }
CLMobile.fillNames()                   // → 对当前自选股补名字
CLMobile.getMark()                     // → 时间戳（markAt 是 setter，别拿它当 getter）
CLMobile.armMark(true)                 // → 进入取点模式（只待放置，不落标记）
CLMobile.tapMark(x, y, view)           // → 在 x 处落标记（取点模式下 touch.js 会自动调）
CLMobile.markX(view)                   // → 标记线画在哪个 x，-1 = 无标记或在窗口外
CLMobile.gotoMark()                    // → 把标记平移回画面正中
CLMobile.setFullscreen(true/false)     // → 切全屏（会一起处理原生沉浸与画布重算）
```

### 踩坑备忘（调试 API 的真实签名）

| 别这么写 | 要这么写 | 说明 |
|---------|---------|------|
| `CLMarket.fetchKline({code, klt, fqt})` | `CLMarket.fetchKline(code, period, limit, adjust)` | 参数是位置参数，period 用 `'day'`/`'week'` 这类字符串 |
| `CLMobile.markAt()` 当 getter | `CLMobile.getMark()` | `markAt` 是 setter，无参调用静默返回 `undefined` |
| 读 `localStorage` 判断自选 | 用原生 store / `CLMobile.fillNames()` 的返回值 | 自选存在 SharedPreferences，不在 localStorage |
| 用 `cssRules` 探测媒体查询 | 直接查目标元素的 `getComputedStyle` | `file://` 下 `<link>` 样式表是 opaque origin，`cssRules` 抛 SecurityError → 探测结果假空 |
| 锁屏时用 `adb input tap` 点屏幕 | `--tap x y`（CDP 注入）或页面内合成 `TouchEvent` | 锁屏时 adb 的点击全被锁屏界面吃掉；`Input.dispatchTouchEvent` 也会挂到超时。合成事件的坐标直接是 CSS 视口坐标，还省掉 ×dpr 换算 |

---

## 十七、本地验证记录

搭建与改动时跑过的测试，都在本机真实环境：

| 测试 | 命令 | 结果 |
|------|------|------|
| 缠论引擎单元测试 | `node tests/test_chan.js`（插件目录） | **41 通过 / 0 失败** |
| 静态自检 | `node tools/check_web.js` | **全部通过**（同步一致性、加载顺序、桥接契约、CSS 结构） |
| 真浏览器冒烟 | `node tools/smoke.js` | **全部通过**（78 项，含取点落点、长按抗抖、跨周期跟随、全屏切换、主源挂掉切备源、自选分类与涨跌幅） |
| 布局测量 | `node tools/measure.js 400x835 851x400` | 自动测「默认」和「翻转全屏」两组，见下表 |
| 预览页 | `node tools/make_preview.js` | 无报错，800 根 K 线 / 118 笔 / 13 中枢全部渲染 |
| 真机布局 | `node tools/measure_device.js` | 见下表 |
| 真机功能 | `node tools/acceptance.js` | 数据源 / 名称 / 悬浮按钮 / 标记线 / 全屏，一次跑完 |

冒烟测试的具体数据（茅台日线 800 根）：

```
K 线 800 根 / 笔 118 / 线段 18 / 中枢 13 / 背驰 10 / 买卖点 15
```

与 `node tests/test_chan.js` 里引擎直跑的结果**完全一致** —— 说明
「原生桥 → market.js 解析 → chan.js 引擎 → canvas 渲染」整条链路无损。

界面指标（`measure.js` 模拟视口，每组自动测「默认」和「翻转全屏」两次）：

| 视口 | 状态 | 控制区合计 | 图表 canvas | 占屏高 |
|------|------|-----------|------------|--------|
| 竖屏 400×835 | 默认（非全屏） | 181px (22%) | 630px | 75% |
| 竖屏 400×835 | 全屏 | 39px (5%) | **788px** | **94%** |
| 横屏 851×400 | 默认（**横屏默认就是全屏**） | 39px (10%) | **353px** | **88%** |
| 横屏 851×400 | 退出全屏 | 105px (26%) | 279px | 70% |

> 全屏开关的价值就是上面这两组差值：竖屏 **+158px**、横屏 **+74px**。

**真机**读数（小米 14 物理旋转）：

| 方向 | 视口 | 状态 | 顶栏 | 面板头 | 状态栏 | 控制区合计 | 图表 canvas |
|------|------|------|------|--------|--------|-----------|------------|
| 竖屏 | 400×835 | 非全屏 | 46px | 89px（周期标签 2 行） | 49px | 181px (22%) | 626px |
| 竖屏 | 400×**851**（沉浸） | 全屏 | — | 39px | — | 39px (5%) | **802px** |
| 横屏 | 851×345 | 非全屏 | 38px | 45px（压成 1 行） | 22px | 105px (30%) | 222px |
| 横屏 | 851×**400**（沉浸） | 全屏 | — | 39px | — | 39px (10%) | **351px** |

横屏画布 222px → 351px 是 **+58%**。`mobile.css` 注释里的目标是
顶栏 36 / 面板头 36 / 状态 20 ≈ 92px，实测非全屏 105px 已经接近（差在字体行高和 safe-area）。

另有两条自检，保证"全屏"不是把图画糊：

- `canvas.width/height` 始终等于 CSS 尺寸 × DPR（如 843×222 → 2529×666，802 → 2406），
  说明 `fitCanvas` 在视口变化时**重建了绘制缓冲区**，而不是把原来的图拉伸。
- 全屏切换后立刻读 `clientHeight` 就能拿到新值，不依赖下一帧 —— 早期版本用
  `requestAnimationFrame` 单条路，在远程调试驱动时整帧不触发，表现是"顶栏没了、
  画布还是矮的"。现在走「强制同步重排 + `setTimeout` 兜底」两条路。
