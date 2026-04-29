@echo off
cd /d "%~dp0"
echo Starting Discord bot from %CD%
echo Logs will also write to bot.log
echo.

if not exist "package.json" (
  echo package.json was not found. Make sure this file is inside the bot folder.
  pause
  exit /b 1
)

if not exist "node_modules" (
  npm install
)

:start
echo [%date% %time%] Starting bot... >> bot.log
powershell -NoProfile -ExecutionPolicy Bypass -Command "& npm.cmd start 2>&1 | Tee-Object -FilePath bot.log -Append"
echo.
echo Bot stopped or crashed. Exit code: %ERRORLEVEL%
echo Check bot.log in this folder for the error.
echo.
choice /c YN /m "Restart bot now"
if errorlevel 2 goto end
goto start

:end
pause
