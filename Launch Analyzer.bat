@echo off
REM ============================================================================
REM  Playlist Analyzer Launcher (Windows)
REM  1. Checks if Python 3 and SQLite are available on this PC.
REM  2. If available, starts server.py for on-disk SQLite storage in playlist_tracker.db.
REM  3. If Python is missing or fails, opens index.html directly in Browser DB mode.
REM ============================================================================
setlocal
cd /d "%~dp0"

REM Try Windows Python Launcher ("py -3") first
py -3 -c "import sqlite3" >nul 2>nul
if not errorlevel 1 goto :run_py

REM Fall back to plain "python" on PATH
python -c "import sqlite3" >nul 2>nul
if not errorlevel 1 goto :run_python
goto :fallback

:run_py
py -3 "%~dp0server.py" %*
if not errorlevel 1 exit /b 0
goto :server_failed

:run_python
python "%~dp0server.py" %*
if not errorlevel 1 exit /b 0

:server_failed
REM The server started but crashed (locked/corrupt DB, etc.). Don't silently switch to browser
REM storage - that is a SEPARATE, empty database and would look like all progress vanished.
echo.
echo The SQLite server stopped with an error (see the message above).
echo Your progress is safe in playlist_tracker.db. Fix the error and run this launcher again.
echo Press any key to open standalone browser mode instead (uses separate browser storage)...
pause >nul

:fallback
echo Python SQLite server unavailable or exited - opening standalone HTML mode...
start "" "%~dp0index.html"
exit /b 0
