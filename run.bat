@echo off
setlocal
cd /d "%~dp0"

echo ==========================================
echo   CODEON PHOTOBOOTH - Local Dev Launcher
echo ==========================================

if not exist "backend\.venv\Scripts\python.exe" (
    echo [ERROR] backend\.venv not found. Create Python venv first.
    pause
    exit /b 1
)

if not exist "backend\.env" (
    echo [INFO] Copying backend\.env.example to backend\.env ...
    copy /Y "backend\.env.example" "backend\.env" >nul
)

echo [1/3] Running DB migration and seed...
pushd backend
".venv\Scripts\alembic.exe" upgrade head
".venv\Scripts\python.exe" -m app.cli init-db
popd

echo [2/3] Starting Backend (FastAPI :8000)...
start "CODEON Backend" /D "%~dp0backend" cmd /k ".venv\Scripts\uvicorn.exe app.main:app --reload --host 0.0.0.0 --port 8000"

echo [3/3] Starting Frontend (Vite :5173)...
start "CODEON Frontend" /D "%~dp0frontend" cmd /k "npm run dev"

echo.
echo Started! Open in your browser:
echo   - Kiosk   : http://localhost:5173
echo   - Admin   : http://localhost:5173/admin
echo   - Display : http://localhost:5173/display
echo.
echo Create admin account (if not created yet):
echo   cd backend ^&^& .venv\Scripts\python -m app.cli create-admin --username admin --role super_admin
echo.
pause
