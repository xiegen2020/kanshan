@echo off
setlocal
cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="
set "PET_DATA=%~dp0data"
set "PET_VOICE_TRACE=1"
if not exist "%~dp0dist\main\index.cjs" call npm run build
start "" "%~dp0node_modules\electron\dist\electron.exe" .
