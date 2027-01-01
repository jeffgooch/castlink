@echo off
title CastLink
cd /d "%~dp0"
where python >nul 2>nul
if errorlevel 1 (
  echo CastLink needs Python. Get it free at https://www.python.org/downloads/
  echo Tick "Add python.exe to PATH" while installing, then open this again.
) else (
  python castlink.py
)
pause
