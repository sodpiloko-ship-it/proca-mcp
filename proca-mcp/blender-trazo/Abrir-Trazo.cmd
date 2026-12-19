@echo off
rem Abre Blender con la interfaz de dibujo PROCA R · Trazo (panel N > PROCA R).
set "BL=C:\Program Files\Blender Foundation\Blender 5.2\blender.exe"
if defined PROCA_BLENDER set "BL=%PROCA_BLENDER%"
if not exist "%BL%" ( echo No se encontro Blender 5.2 en "%BL%" & pause & exit /b 1 )
set "PROCA_PUENTE=1"
start "" "%BL%" --python "%~dp0proca_trazo.py"
