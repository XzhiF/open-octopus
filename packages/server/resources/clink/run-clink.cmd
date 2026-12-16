@echo off
chcp 65001>nul
set "CLINK_EXE=%~dp0clink_x64.exe"
if /i "%PROCESSOR_ARCHITECTURE%"=="ARM64" set "CLINK_EXE=%~dp0clink_arm64.exe"
if /i "%PROCESSOR_ARCHITECTURE%"=="x86" set "CLINK_EXE=%~dp0clink_x86.exe"
if defined PROCESSOR_ARCHITEW6432 set "CLINK_EXE=%~dp0clink_x64.exe"
if not exist "%CLINK_EXE%" exit /b 1
"%CLINK_EXE%" inject --quiet
