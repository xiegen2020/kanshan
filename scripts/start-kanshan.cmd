@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0.."
set "ELECTRON_RUN_AS_NODE="
set "PET_DATA=%CD%\data"
set "PET_VOICE_TRACE=1"
if not exist "%CD%\dist\main\index.cjs" call npm run build
echo [刘看山] 正在启动桌面宠物与 Muse 工作室 (PET_DATA=%PET_DATA%)...
"%CD%\node_modules\electron\dist\electron.exe" "%CD%"
set "EXIT_CODE=%ERRORLEVEL%"
echo.
echo [刘看山] 进程已退出，退出码=%EXIT_CODE%，详细日志见 data\app.log
pause
