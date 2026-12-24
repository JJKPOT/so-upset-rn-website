@echo off
setlocal
cd /d "%~dp0"
title Fixing the game website
set "LOG=%~dp0fix-log.txt"
echo started %date% %time%> "%LOG%"
where npx >nul 2>nul
if errorlevel 1 (set "RW=railway") else (set "RW=npx -y @railway/cli@latest")
echo Checking and uploading again (about 2 minutes, no typing)...
call %RW% service website >> "%LOG%" 2>&1
echo ==== last upload: build logs>> "%LOG%"
call %RW% logs ac9a674e-2869-4399-bf05-3e66c236b82c --build --lines 80 >> "%LOG%" 2>&1
echo ==== last upload: deploy logs>> "%LOG%"
call %RW% logs ac9a674e-2869-4399-bf05-3e66c236b82c --deployment --lines 80 >> "%LOG%" 2>&1
call %RW% status --json > "%~dp0status2.json" 2>> "%LOG%"
call %RW% variable set RAILWAY_RUN_UID=0 --service website --skip-deploys >> "%LOG%" 2>&1
echo ==== new upload: build>> "%LOG%"
call %RW% up --ci --service website >> "%LOG%" 2>&1
echo [upload %errorlevel%]>> "%LOG%"
echo Waiting for it to start...
timeout /t 60 /nobreak >nul
echo ==== new upload: deploy logs>> "%LOG%"
call %RW% logs --deployment --lines 60 >> "%LOG%" 2>&1
echo [finished]>> "%LOG%"
echo.
echo Done. You can close this window.
timeout /t 15 >nul
