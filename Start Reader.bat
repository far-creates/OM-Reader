@echo off
setlocal
cd /d "%~dp0Code"
if not exist ".venv\Scripts\python.exe" (
    echo Creating the local Python environment...
    py -3 -m venv .venv
    if errorlevel 1 goto failed
    ".venv\Scripts\python.exe" -m pip install --upgrade pip
    if errorlevel 1 goto failed
)
".venv\Scripts\python.exe" -c "import flask, fitz, webview" >nul 2>&1
if errorlevel 1 (
    echo Installing or updating required packages...
    ".venv\Scripts\python.exe" -m pip install -r requirements.txt
    if errorlevel 1 goto failed
)
if /I "%~1"=="--setup-only" exit /b 0
start "" ".venv\Scripts\pythonw.exe" desktop.py
exit /b 0
:failed
powershell -NoProfile -Command "Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('OM PDF Reader could not start. Check Python 3.10+, the configured Data drive, and Microsoft Edge WebView2 Runtime.','OM PDF Reader','OK','Error') | Out-Null"
exit /b 1
