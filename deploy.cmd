@echo off
setlocal
cd /d "%~dp0"
title Putting the game website online
set "LOG=%~dp0deploy-log.txt"
set "SVC=website"
echo started %date% %time%> "%LOG%"

rem Railway's command-line tool: the newest one through npx if Node is installed, else the installed one
where npx >nul 2>nul
if errorlevel 1 (set "RW=railway") else (set "RW=npx -y @railway/cli@latest")
echo tool: %RW%>> "%LOG%"
echo Getting Railway ready...
call %RW% --version >> "%LOG%" 2>&1
if errorlevel 1 goto fail

rem 1. signed in?
call %RW% whoami >> "%LOG%" 2>&1
if errorlevel 1 (
	echo.
	echo Sign in to Railway in the browser window that opens.
	call %RW% login
	call %RW% whoami >> "%LOG%" 2>&1
	if errorlevel 1 goto fail
)
echo [signed in]>> "%LOG%"

rem 2. the project (skipped if this folder is already linked to one)
call %RW% status >nul 2>nul
if errorlevel 1 (
	echo Making the Railway project...
	call %RW% init --name so-upset-rn-website
	if errorlevel 1 goto fail
)
call %RW% status >> "%LOG%" 2>&1
echo [project ok]>> "%LOG%"

rem 3. the service (an error here just means it's already there)
call %RW% add --service %SVC% >> "%LOG%" 2>&1
echo [service step done]>> "%LOG%"

rem 4. the dashboard password: typed by you, hidden, sent straight to Railway
echo.
echo ==========================================================
echo  Choose a password for your dashboard and press Enter.
echo  (Nothing shows while you type. Keep it somewhere safe.)
echo ==========================================================
powershell -NoProfile -Command "$p = Read-Host 'Dashboard password' -AsSecureString; [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($p))" | %RW% variable set ADMIN_PASSWORD --stdin --service %SVC% --skip-deploys >> "%LOG%" 2>&1
if errorlevel 1 goto fail
echo [password set]>> "%LOG%"
echo Password saved. The rest is automatic.

rem 5. port + the volume where all the data lives
call %RW% variable set PORT=8080 --service %SVC% --skip-deploys >> "%LOG%" 2>&1
call %RW% volume add --mount-path /data --service %SVC% >> "%LOG%" 2>&1
echo [volume step done]>> "%LOG%"

rem 6. upload and build
echo Uploading the website...
call %RW% up --detach --service %SVC% >> "%LOG%" 2>&1
if errorlevel 1 goto fail
echo [uploaded]>> "%LOG%"

rem 7. the address
call %RW% domain --port 8080 --service %SVC% --json > "%~dp0domain.json" 2>> "%LOG%"
type "%~dp0domain.json" >> "%LOG%"
call %RW% status --json > "%~dp0status.json" 2>> "%LOG%"
echo [domain step done]>> "%LOG%"
echo [finished]>> "%LOG%"
echo.
echo Done. The website is building on Railway. You can close this window.
timeout /t 20 >nul
exit /b 0

:fail
echo [failed]>> "%LOG%"
echo.
echo Something went wrong. Details are in deploy-log.txt next to this file.
pause
exit /b 1
