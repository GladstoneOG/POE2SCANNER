@echo off
setlocal enabledelayedexpansion
cd /d "%~dp0"

set "VENV_DIR=%~dp0.venv"
set "VENV_PY=%VENV_DIR%\Scripts\python.exe"
set "VENV_PYW=%VENV_DIR%\Scripts\pythonw.exe"
set "STAMP_FILE=%VENV_DIR%\.deps_installed"

if not exist "%VENV_PY%" (
    echo [PoE2 Companion] Creating Python virtual environment in .venv ...
    where python >nul 2>&1
    if errorlevel 1 (
        echo [ERROR] Python 3.10+ was not found in PATH.
        echo Please install Python 3.12 from https://www.python.org/downloads/ and check "Add Python to PATH".
        pause
        exit /b 1
    )
    python -m venv "%VENV_DIR%"
    if errorlevel 1 (
        echo [ERROR] Failed to create virtual environment.
        pause
        exit /b 1
    )
)

if not exist "%STAMP_FILE%" (
    echo [PoE2 Companion] Installing dependencies ^(first run may take 1-2 minutes^)...
    "%VENV_PY%" -m pip install --upgrade pip
    "%VENV_PY%" -m pip install -r "%~dp0requirements.txt"
    if errorlevel 1 (
        echo [ERROR] Failed to install dependencies.
        pause
        exit /b 1
    )
    echo installed > "%STAMP_FILE%"
)

if exist "%VENV_PYW%" (
    start "" "%VENV_PYW%" -m poe2_companion %*
    exit /b 0
)

start "" "%VENV_PY%" -m poe2_companion %*
exit /b 0
