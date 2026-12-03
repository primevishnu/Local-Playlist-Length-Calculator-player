@echo off
setlocal
cd /d "%~dp0"

py -3 -c "import sqlite3" >nul 2>nul
if not errorlevel 1 goto :run_py

python -c "import sqlite3" >nul 2>nul
if not errorlevel 1 goto :run_python
goto :fallback

:run_py
py -3 "%~dp0server.py" %*
if not errorlevel 1 exit /b 0
goto :fallback

:run_python
python "%~dp0server.py" %*
if not errorlevel 1 exit /b 0

:fallback
echo Python SQLite server unavailable or exited - opening standalone HTML mode...
start "" "%~dp0index.html"
exit /b 0
