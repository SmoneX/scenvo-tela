@echo off
chcp 65001 >nul
rem Scenvo-tela one-click launcher.
rem Usage: start.cmd [tela^|comfy^|both^|host]   (default: tela)
setlocal
cd /d "%~dp0"

if exist "apps\web\dist\index.html" goto find_node
echo 前端尚未构建：请先运行 pnpm install ^&^& pnpm build
pause
exit /b 1

:find_node
set "NODE_EXE="
if defined SCENVO_NODE if exist "%SCENVO_NODE%" set "NODE_EXE=%SCENVO_NODE%"
if not defined NODE_EXE (
  where node >nul 2>nul && set "NODE_EXE=node"
)
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"
if not defined NODE_EXE (
  echo 未找到 Node.js。请安装 Node.js 20+，或设置 SCENVO_NODE 指向 node.exe。
  pause
  exit /b 1
)

if not "%~1"=="" goto run
set "MODE=tela"
goto run_explicit
:run
set "MODE=%~1"
:run_explicit
"%NODE_EXE%" "scripts\launch.mjs" "%MODE%"
if errorlevel 1 pause
