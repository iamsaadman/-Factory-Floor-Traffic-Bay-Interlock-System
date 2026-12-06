@echo off
setlocal
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-Interlock.ps1"
if errorlevel 1 pause
