@echo off
rem Double-click to start. The first start creates .venv and installs the Python packages.
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  echo First start: setting up. This needs internet and takes a few minutes.
  py -3.12 -m venv .venv 2>nul || py -3 -m venv .venv || python -m venv .venv
  if errorlevel 1 goto nopython
)
rem Install the packages the first time, and again when a new version needs others.
fc /b "requirements.txt" ".venv\gcad-ready.txt" >nul 2>&1
if errorlevel 1 (
  ".venv\Scripts\python.exe" -m pip install -r requirements.txt
  if errorlevel 1 goto failed
  copy /y "requirements.txt" ".venv\gcad-ready.txt" >nul
)
if not exist "frontend\dist\index.html" (
  echo Building the interface, which needs Node.js 22 or newer...
  pushd frontend
  call npm ci && call npm run build
  popd
)
if not exist "frontend\dist\index.html" goto failed
".venv\Scripts\python.exe" -m backend %*
pause
exit /b
:nopython
echo Python was not found. Install Python 3.12 from https://www.python.org/downloads/ and try again.
pause
exit /b 1
:failed
echo Setup did not finish. The messages above say why.
pause
exit /b 1
