@echo off
setlocal
cd /d "%~dp0"

echo ============================================
echo   LeADS - Tauri Release Build
echo ============================================
echo.

REM ---- Sanity checks ------------------------------------------------
where npm >nul 2>nul
if errorlevel 1 (
  echo [ERROR] npm not found on PATH. Install Node.js first.
  pause
  exit /b 1
)

where cargo >nul 2>nul
if errorlevel 1 (
  echo [ERROR] cargo not found on PATH. Install the Rust toolchain first.
  pause
  exit /b 1
)

if not exist "node_modules\@tauri-apps\cli" (
  echo [SETUP] node_modules missing - running npm install...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
)

REM ---- Build --------------------------------------------------------
echo [1/2] Building frontend + native app (release)...
echo       First run can take 5-15 minutes. Grab a coffee.
echo.

call npm run tauri build
if errorlevel 1 (
  echo.
  echo [ERROR] Build failed. See the output above.
  pause
  exit /b 1
)

echo.
echo [2/2] Done. Output:
echo.
echo   src-tauri\target\release\app.exe
echo   src-tauri\target\release\bundle\msi\*.msi
echo   src-tauri\target\release\bundle\nsis\*-setup.exe
echo.

REM ---- Open the output folder --------------------------------------
if exist "src-tauri\target\release\bundle" (
  explorer "src-tauri\target\release\bundle"
)

pause
endlocal
