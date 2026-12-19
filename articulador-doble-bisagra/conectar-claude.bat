@echo off
rem Inicia sesion de Claude una sola vez, para que el asistente del articulador use tu suscripcion.
set "EXE="
for /f "delims=" %%f in ('dir /b /s /o:d "%LOCALAPPDATA%\Claude-Data\claude.exe" 2^>nul') do set "EXE=%%f"
where claude >nul 2>nul && set "EXE=claude"
if not defined EXE (echo No encontre Claude Code en este equipo. & pause & exit /b 1)
"%EXE%" auth login
"%EXE%" auth status
pause
