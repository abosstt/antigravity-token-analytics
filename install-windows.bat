@echo off
setlocal EnableExtensions
chcp 65001 >nul

:: Purpose: Install or update Token Analytics (token-analytics v0.3.0) into the current user's Antigravity plugin directory.
:: Target:  %USERPROFILE%\.gemini\config\plugins\token-analytics
:: Safety:  Idempotent overwrite of plugin code only; preserves %USERPROFILE%\.gemini\antigravity\sidecar_data\token-analytics (pricing.json, update-state.json, backups) and other plugins. Requires Node.js >= 22, no admin rights required.

set "REPO_DIR=%~dp0"
set "SRC_DIR=%REPO_DIR%plugin"
set "TARGET_DIR=%USERPROFILE%\.gemini\config\plugins\token-analytics"

echo.
echo [Token Analytics] 安装脚本 (Windows)
echo 源目录: %SRC_DIR%
echo 目标目录: %TARGET_DIR%
echo.

if not exist "%SRC_DIR%\plugin.json" (
  echo [错误] 未找到 "%SRC_DIR%\plugin.json"，请确认在仓库或发布包根目录执行此脚本。
  pause
  exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
  echo [错误] 未检测到 Node.js，请先安装 Node.js 22 或更高版本后再试。
  pause
  exit /b 1
)

for /f "tokens=1 delims=." %%A in ('node -e "console.log(process.versions.node.split('.')[0])"') do set "NODE_MAJOR=%%A"
if %NODE_MAJOR% LSS 22 (
  echo [错误] 当前 Node.js 主版本为 v%NODE_MAJOR%，插件需要 Node.js 22 或更高版本（依赖内置 node:sqlite）。
  pause
  exit /b 1
)

if not exist "%USERPROFILE%\.gemini\config\plugins" (
  mkdir "%USERPROFILE%\.gemini\config\plugins"
)
if not exist "%TARGET_DIR%" (
  mkdir "%TARGET_DIR%"
)

robocopy "%SRC_DIR%" "%TARGET_DIR%" /MIR /NFL /NDL /NJH /NJS /NP
set "RC=%ERRORLEVEL%"
if %RC% GEQ 8 (
  echo [错误] 文件同步失败（robocopy 退出码 %RC%），请检查 Antigravity 是否正在锁定文件。
  pause
  exit /b 1
)

echo [成功] 已将 Token Analytics 安装/更新至：
echo        %TARGET_DIR%
echo.
echo 后续步骤：
echo   1. 若 Antigravity 正在运行，请在 Plugins Manager 中关闭并重新开启 Token Analytics（或重启 Antigravity）。
echo   2. 原有的 sidecar_data 配置（pricing.json / 更新偏好）已完整保留。
echo.
pause
exit /b 0
