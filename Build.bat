@echo off
setlocal EnableExtensions
set "TOP=%~dp0"
set "SRC=%~dp0_source"
set "LOG=%~dp0build-log.txt"
title Task Reminder - build
if not exist "%SRC%\package.json" goto badfolder
cd /d "%SRC%"

echo.
echo  ============================================================
echo   Task Reminder - building the program
echo   Needs internet. Takes 3-6 minutes. Installs nothing.
echo  ============================================================
echo.

rem --- everything the build downloads stays inside _source\_tools and is deleted again at the end
set "TOOLS=%SRC%\_tools"
set "npm_config_cache=%TOOLS%\cache\npm"
set "ELECTRON_CACHE=%TOOLS%\cache\electron"
set "ELECTRON_BUILDER_CACHE=%TOOLS%\cache\electron-builder"
set "CSC_IDENTITY_AUTO_DISCOVERY=false"
set "npm_config_update_notifier=false"
type nul > "%LOG%"

echo "%~dp0"| find " " >nul
if not errorlevel 1 echo  Tip: if this fails, move this folder to a short path such as C:\TaskReminder and run it again.& echo.

rem --- Node.js is only needed for building: use this PC's if it is new enough, otherwise fetch a portable copy
if exist "%TOOLS%\node\node.exe" goto usePortable
where node >nul 2>nul
if errorlevel 1 goto needNode
set "NODEMAJOR=0"
for /f "delims=" %%v in ('node -p "parseInt(process.versions.node)"') do set "NODEMAJOR=%%v"
if %NODEMAJOR% GEQ 22 goto nodeReady
:needNode
echo  Getting Node.js (one time, about 30 MB) ...
powershell -NoProfile -ExecutionPolicy Bypass -File "%SRC%\get-node.ps1" -Dest "%TOOLS%" >> "%LOG%" 2>&1
if errorlevel 1 goto nodeFail
:usePortable
if not exist "%TOOLS%\node\node.exe" goto nodeFail
set "PATH=%TOOLS%\node;%PATH%"
:nodeReady
echo  [1/3] Node.js is ready.

echo  [2/3] Downloading the build tools (about 100 MB) ...
call npm install --no-audit --no-fund --loglevel=error >> "%LOG%" 2>&1
if errorlevel 1 goto fail

echo  [3/3] Building the program. It can look quiet for a few minutes - please wait ...
call npm run dist >> "%LOG%" 2>&1
if not errorlevel 1 goto built
echo        First try failed, trying a second way ...
call npm run dist:noedit >> "%LOG%" 2>&1
if errorlevel 1 goto fail
set "NOICON=1"

:built
if not exist "%SRC%\dist\Task-Reminder.exe" goto fail
if not exist "%TOP%Task Reminder" mkdir "%TOP%Task Reminder"
copy /y "%SRC%\dist\Task-Reminder.exe" "%TOP%Task Reminder\Task-Reminder.exe" >nul
if errorlevel 1 goto copyfail
echo        Cleaning up ...
rmdir /s /q "%SRC%\dist" 2>nul
rmdir /s /q "%SRC%\node_modules" 2>nul
rmdir /s /q "%SRC%\_tools" 2>nul
del "%SRC%\package-lock.json" 2>nul
del "%LOG%" 2>nul
echo.
echo  ============================================================
echo   DONE.
echo   Your program is in the folder:   Task Reminder
echo   Copy or move that folder anywhere you like,
echo   then open Task-Reminder.exe inside it.
echo  ============================================================
if defined NOICON echo   (File Explorer shows a plain icon for the exe; the window and tray icons are fine.)
echo.
explorer "%TOP%Task Reminder"
pause
exit /b 0

:badfolder
echo.
echo  The _source folder is missing. Unzip the whole zip file first,
echo  and keep the _source folder next to Build.bat.
pause
exit /b 1

:copyfail
echo.
echo  Could not replace Task-Reminder.exe in the "Task Reminder" folder.
echo  Is the program running? Right-click its tray icon, choose Quit, then run Build.bat again.
pause
exit /b 1

:nodeFail
echo.
echo  Could not get Node.js automatically. Details are in:  %LOG%
echo  Ask for "Node.js LTS" from your company software centre and run this file again,
echo  or build on another PC that has internet.
pause
exit /b 1

:fail
echo.
echo  Something went wrong. The details are in:  %LOG%
echo   - ENOTFOUND, ETIMEDOUT or 403 in the log: this network blocks github.com or npmjs.org.
echo     Run Build.bat on another PC (for example at home) and bring the "Task Reminder" folder over.
echo     The finished program needs no internet.
pause
exit /b 1
