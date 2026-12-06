@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "PET_DATA=%~dp0data"
echo 正在启动刘看山 Web 体验版 (http://127.0.0.1:3721) ...
npx tsx scripts/web-server.ts
pause
