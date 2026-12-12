@echo off
cd /d "%~dp0"
set NARRATIVE_ENABLE_MODEL=0
if exist ".runtime\python.exe" (
    ".runtime\python.exe" server.py
) else (
    python server.py
)
pause
