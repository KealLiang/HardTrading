@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
REM ============================================================
REM  ChanLens 一键升级：装 dist 里最新的 release APK 到手机（双击即可）
REM
REM  前置条件：开发者选项里「USB调试」和「USB安装」都要打开。
REM            只开「USB调试（安全设置）」不够 —— 那个管的是模拟点击，
REM            「USB安装」才管 adb 装应用，不开必报 INSTALL_FAILED_USER_RESTRICTED。
REM ============================================================
set ADB=D:\Coding\apps\Android\Sdk\platform-tools\adb.exe
set DIST=%~dp0..\dist
set APK=

for /f "delims=" %%f in ('dir /b /o-n "%DIST%\ChanLens-*-release.apk" 2^>nul') do (
  if "!APK!"=="" set APK=%DIST%\%%f
)
if "!APK!"=="" (
  echo [错误] dist 里没有 release APK，请先出包：
  echo        python D:\Coding\apps\Android\tools\sign_release.py D:\Trading\android\ChanLens
  pause & exit /b 1
)

echo 要安装的是：!APK!
echo.
echo 检查设备...
"%ADB%" devices
echo.

set INST=
for /f %%k in ('"%ADB%" shell getprop persist.security.adbinstall 2^>nul') do set INST=%%k
if "!INST!"=="" (
  echo [警告] 「USB安装」看起来没开。
  echo        去 设置 - 更多设置 - 开发者选项 - USB安装（允许通过USB安装应用）
  echo        不改的话下一步一定失败；也可以直接把 APK 拷到手机点开装。
  echo.
)

"%ADB%" install -r "!APK!"
if errorlevel 1 (
  echo.
  echo [失败]
  echo   INSTALL_FAILED_USER_RESTRICTED -^> 去开发者选项打开「USB安装」
  echo   INSTALL_FAILED_UPDATE_INCOMPATIBLE -^> 手机上装的是 debug 版，先执行：
  echo     adb shell cmd package uninstall -k com.keal.chanlens
  pause & exit /b 1
)

echo.
echo 启动 App ...
"%ADB%" shell am start -n com.keal.chanlens/.MainActivity
timeout /t 8 /nobreak >nul
"%ADB%" logcat -d -t 100 -s ChanLens:V AndroidRuntime:E
echo.
echo 完成。网页层日志：adb logcat -s ChanLens
echo 远程调试界面：电脑 Chrome 打开 chrome://inspect
pause
