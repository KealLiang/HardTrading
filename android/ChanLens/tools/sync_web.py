# -*- coding: utf-8 -*-
"""
把 Chrome 扩展的网页代码同步进安卓工程的 assets 目录。

设计原则：**安卓端不复制粘贴一份核心代码**，而是每次从插件目录同步。
这样 core/chan.js（缠论引擎）和 chart/renderer.js（渲染）改一次，
浏览器插件和手机 App 同时生效，不存在两份代码漂移的问题。

只同步「运行时真正需要的」文件，dev/ tools/ tests/ python/ icons/
background/ 站点注入脚本一律不进 APK。

用法：
    python tools/sync_web.py
"""

import os
import shutil
import sys

SRC = r"D:\Trading\plugins\chanlens"
DST = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                   "app", "src", "main", "assets")

# (源相对路径, 目标相对路径)
FILES = [
    ("core/indicators.js",  "core/indicators.js"),
    ("core/chan.js",        "core/chan.js"),
    ("core/market.js",      "core/market.js"),
    ("core/scanner.js",     "core/scanner.js"),
    ("core/track.js",       "core/track.js"),          # 1.6.0 新增：缠论追踪模式
    ("chart/renderer.js",   "chart/renderer.js"),
    ("chart/mergedview.js", "chart/mergedview.js"),   # 1.5.0 新增：缠论K线显示视图
    ("ui/panel.js",         "ui/panel.js"),
    ("ui/panel.css",        "ui/panel.css"),
    ("app/app.js",          "app/app.js"),
    ("app/app.css",         "app/app.css"),
    # 速查卡内容：三端（插件/测试页/安卓）共用同一份，不再各自内嵌一份 HTML
    ("app/mantra-content.js", "app/mantra-content.js"),
    ("content/datasource.js", "content/datasource.js"),
]


def main():
    if not os.path.isdir(SRC):
        print("源目录不存在: %s" % SRC)
        return 1

    copied = 0
    for src_rel, dst_rel in FILES:
        if dst_rel is None:
            continue
        src = os.path.join(SRC, src_rel)
        dst = os.path.join(DST, dst_rel)
        if not os.path.isfile(src):
            print("[跳过] 源文件缺失: %s" % src_rel)
            continue
        os.makedirs(os.path.dirname(dst), exist_ok=True)
        shutil.copy2(src, dst)
        copied += 1
        print("[同步] %-26s -> %s (%d bytes)" %
              (src_rel, dst_rel, os.path.getsize(dst)))

    # 安卓端手写的文件（mobile/*, index.html）不在此脚本管理范围，不会被覆盖
    mobile = os.path.join(DST, "mobile")
    if not os.path.isdir(mobile):
        print("[警告] assets/mobile 不存在，移动端适配层缺失")

    print("\n完成，同步 %d 个文件。下一步：Android Studio 里 Build → Make Project" % copied)
    return 0


if __name__ == "__main__":
    sys.exit(main())
