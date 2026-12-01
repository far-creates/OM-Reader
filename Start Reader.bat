@echo off
setlocal
cd /d "%~dp0Code"
set "PY=.venv\Scripts\python.exe"

if not exist "%PY%" (
    echo Creating the local Python environment...
    set "BASEPY="
    for %%V in (3.12 3.11 3.10 3) do (
        if not defined BASEPY (
            py -%%V -c "import sys" >nul 2>&1 && set "BASEPY=py -%%V"
        )
    )
    if not defined BASEPY (
        python -c "import sys; sys.exit(0 if (3,10) <= sys.version_info[:2] <= (3,13) else 1)" >nul 2>&1 && set "BASEPY=python"
    )
    if not defined BASEPY goto nopython
    %BASEPY% -m venv .venv
    if errorlevel 1 goto failed
    "%PY%" -m pip install --upgrade --disable-pip-version-check pip
)

"%PY%" -c "import flask, fitz, webview" >nul 2>&1
if errorlevel 1 (
    echo Installing or updating required packages...
    "%PY%" -m pip install --disable-pip-version-check -r requirements.txt
    if errorlevel 1 goto failed
)

rem Verify the window backend again and keep pip's/import's own words if it still fails.
"%PY%" -c "import flask, fitz, webview" 2>"%TEMP%\om-reader-setup.log"
if errorlevel 1 (
    echo.
    echo The desktop window component could not be loaded. Details:
    type "%TEMP%\om-reader-setup.log"
    echo.
    echo OM PDF Reader will open in your browser instead. For the native window, install
    echo the app with the official installer from the GitHub releases page.
    echo.
)

if /I "%~1"=="--setup-only" exit /b 0
start "" ".venv\Scripts\pythonw.exe" desktop.py
exit /b 0

:nopython
echo OM PDF Reader needs Python 3.10 - 3.13.
echo Install it from https://www.python.org/downloads/ and run this file again.
powershell -NoProfile -Command "Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('OM PDF Reader needs Python 3.10 - 3.13. Install it from python.org, then run Start Reader.bat again.','OM PDF Reader','OK','Error') | Out-Null"
exit /b 1

:failed
echo.
echo Installing the required packages failed. Last lines of the log:
type "%TEMP%\om-reader-setup.log" 2>nul
powershell -NoProfile -Command "Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('OM PDF Reader could not install its components. Check your internet connection and Python 3.10 - 3.13, then run Start Reader.bat again.','OM PDF Reader','OK','Error') | Out-Null"
exit /b 1
