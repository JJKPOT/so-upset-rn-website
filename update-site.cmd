@echo off
setlocal
cd /d "%~dp0"
title Updating the game website
set "LOG=%~dp0update-log.txt"
echo started %date% %time%> "%LOG%"
where npx >nul 2>nul
if errorlevel 1 (set "RW=railway") else (set "RW=npx -y @railway/cli@latest")
echo Updating the website (about 2 minutes, no typing)...
call %RW% service website >> "%LOG%" 2>&1
call %RW% volume list >> "%LOG%" 2>&1
call %RW% up --ci --service website >> "%LOG%" 2>&1
echo [upload %errorlevel%]>> "%LOG%"
echo Waiting for it to start...
timeout /t 45 /nobreak >nul
call %RW% logs --deployment --lines 30 >> "%LOG%" 2>&1
echo [finished]>> "%LOG%"
echo.
echo Done. You can close this window.
timeout /t 15 >nul
