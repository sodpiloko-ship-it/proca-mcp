@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0" || (echo No se pudo entrar a la carpeta de PROCA Connect & pause & exit /b 1)
set "PYEXE="
set "PYARG="
for %%V in (313 312 311 310) do if not defined PYEXE if exist "%LOCALAPPDATA%\Programs\Python\Python%%V\python.exe" set "PYEXE=%LOCALAPPDATA%\Programs\Python\Python%%V\python.exe"
if not defined PYEXE (where py >nul 2>nul && set "PYEXE=py" && set "PYARG=-3")
if not defined PYEXE (where python >nul 2>nul && set "PYEXE=python")
if not defined PYEXE (
  echo No encuentro Python 3.10 o posterior. Instalalo desde python.org y vuelve a ejecutar este archivo.
  pause
  exit /b 1
)
echo PROCA Connect - instalacion para este usuario de Windows
echo.
echo  1. Instalar o actualizar: accesos en Inicio, arranque con Windows y abrir el panel
echo  2. Instalar sin arrancar con Windows
echo  3. Retirar los accesos (no borra casos ni modulos)
echo  4. Solo revisar este equipo, sin cambiar nada
echo  5. Cancelar
echo.
choice /c 12345 /n /m "Elige 1 a 5: "
if errorlevel 5 exit /b 0
set "OP="
if errorlevel 4 set "OP=--check"
if errorlevel 3 if not errorlevel 4 set "OP=--remove"
if errorlevel 2 if not errorlevel 3 set "OP=--sin-inicio"
"%PYEXE%" %PYARG% instalar.py %OP%
echo.
pause
