@echo off
rem Enciende el servidor local del articulador y abre el navegador. Cierra esta ventana para apagarlo.
cd /d "%~dp0"
set PYTHONIOENCODING=utf-8
start "" /b cmd /c "timeout /t 2 /nobreak >nul & start http://127.0.0.1:8990"
python servidor.py 8990
pause
