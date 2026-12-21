@echo off
setlocal
cd /d "%~dp0"

echo ============================================================
echo   IRON CLASH // v6.0 Online Server (:18947)
echo ============================================================

if not exist "server\owland-server.exe" (
  echo [ERROR] server\owland-server.exe not found.
  echo Please run: cd server ^&^& go build -o owland-server.exe ./cmd/server
  pause
  exit /b 1
)

set "OWLAND_ADDR=:18947"
set "OWLAND_DB_PATH=%~dp0server\owland.db"
set "OWLAND_DATA_DIR=%~dp0data"
set "OWLAND_WEB_DIR=%~dp0dist"

echo Starting server on http://127.0.0.1:18947/?v=6.0 ...
if /i "%~1" NEQ "--no-open" (
  start "" /b powershell -NoProfile -WindowStyle Hidden -Command "for ($i=0; $i -lt 40; $i++) { try { $c=[System.Net.Sockets.TcpClient]::new(); $c.Connect('127.0.0.1',18947); $c.Close(); Start-Process 'http://127.0.0.1:18947/?v=6.0'; break } catch { Start-Sleep -Milliseconds 200 } }"
)

"server\owland-server.exe"
endlocal
