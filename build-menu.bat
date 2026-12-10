@echo off
setlocal
cd /d "%~dp0"

echo ============================================
echo   LeADS - Build Menu
echo ============================================
echo.
echo   1. Fast build       quick, for testing     -> dist\LeADS.exe
echo   2. Release build    optimised              -> dist\LeADS.exe
echo   3. Installer build  MSI + NSIS setup       -> src-tauri\target\release\bundle
echo   4. Cancel
echo.
set "CHOICE="
set /p "CHOICE=Choose a build [1-4]: "

if "%CHOICE%"=="4" exit /b 0

if "%CHOICE%"=="1" set "TARGET=build:quick"
if "%CHOICE%"=="2" set "TARGET=build:dist"
if "%CHOICE%"=="3" set "TARGET=tauri build"

if not defined TARGET (
  echo.
  echo [ERROR] "%CHOICE%" is not a valid choice.
  pause
  exit /b 1
)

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
echo.
echo Running: npm run %TARGET%
echo First build of a profile can take 5-15 minutes.
echo.

call npm run %TARGET%
if errorlevel 1 (
  echo.
  echo [ERROR] Build failed. See the output above.
  pause
  exit /b 1
)

echo.
echo [DONE] %TARGET% finished.
echo.

if "%CHOICE%"=="3" (
  if exist "src-tauri\target\release\bundle" explorer "src-tauri\target\release\bundle"
) else (
  if exist "dist" explorer "dist"
)

pause
endlocal
