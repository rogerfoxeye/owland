@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"

echo ============================================================
echo   AEGIS ZERO // MECHA DUEL - Launching Local Preview
echo ============================================================

where node >nul 2>&1
if errorlevel 1 (
  echo [ERROR] Node.js was not found in PATH. Please install Node.js 18+ first.
  pause
  exit /b 1
)

where npm >nul 2>&1
if errorlevel 1 (
  echo [ERROR] npm was not found in PATH. Please check your Node.js installation.
  pause
  exit /b 1
)

if not exist "node_modules" (
  echo [1/3] Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo [ERROR] npm install failed.
    pause
    exit /b 1
  )
)

if not exist "dist\index.html" (
  echo [2/3] Building production bundle...
  call npm run build
  if errorlevel 1 (
    echo [ERROR] npm run build failed.
    pause
    exit /b 1
  )
)

set "PORT=4173"
for /f "usebackq delims=" %%P in (`powershell -NoProfile -Command "for ($p=4173; $p -le 4183; $p++) { try { $l=[System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback,$p); $l.Start(); $l.Stop(); Write-Output $p; break } catch {} }"`) do (
  set "PORT=%%P"
)

echo [3/3] Starting local server at http://127.0.0.1:%PORT% ...
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "$port=%PORT%; for ($i=0; $i -lt 60; $i++) { try { $c=[System.Net.Sockets.TcpClient]::new(); $c.Connect('127.0.0.1',$port); $c.Close(); Start-Process ('http://127.0.0.1:' + $port); break } catch { Start-Sleep -Milliseconds 250 } }"

if exist ".\node_modules\.bin\vite.cmd" (
  call ".\node_modules\.bin\vite.cmd" preview --port %PORT% --strictPort --host 127.0.0.1
) else (
  call npx vite preview --port %PORT% --strictPort --host 127.0.0.1
)

if errorlevel 1 (
  echo [ERROR] Local preview server exited unexpectedly.
  pause
  exit /b 1
)
endlocal
