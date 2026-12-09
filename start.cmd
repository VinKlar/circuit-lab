@echo off
setlocal
python -c "import sys; sys.exit(sys.version_info.major != 3)" >nul 2>&1
if not errorlevel 1 goto python
py -3 --version >nul 2>&1
if not errorlevel 1 goto launcher
echo Python 3 was not found.
pause
exit /b 1

:python
python "%~dp0server.py" %*
if errorlevel 1 pause
exit /b

:launcher
py -3 "%~dp0server.py" %*
if errorlevel 1 pause
