@echo off
setlocal
cd /d "%~dp0"
title Forgetting every device
echo This makes the website forget every device. The next device that signs in with your password becomes yours.
choice /m "Go ahead"
if errorlevel 2 exit /b 0
where npx >nul 2>nul
if errorlevel 1 (set "RW=railway") else (set "RW=npx -y @railway/cli@latest")
call %RW% service website
call %RW% variable set DEVICE_RESET=%RANDOM%%RANDOM% --service website
echo.
echo Done. In about a minute, open the site's address with /admin on the end and sign in on your device.
pause
