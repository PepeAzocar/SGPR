@echo off
setlocal
title GPR - Inicio del Sistema

rem La raiz del proyecto es la carpeta donde esta este archivo (no una ruta fija).
set "ROOT=%~dp0"
if "%ROOT:~-1%"=="\" set "ROOT=%ROOT:~0,-1%"
set "API=%ROOT%\apps\api"
set "WEB=%ROOT%\apps\web"

echo ============================================================
echo                 GPR - INICIO DEL SISTEMA
echo ============================================================
echo.

if not exist "%ROOT%" (
 echo [ERROR] No se encontro el proyecto: %ROOT%
 pause
 exit /b 1
)

if not exist "%API%\package.json" (
 echo [ERROR] No se encontro apps\api\package.json
 pause
 exit /b 1
)

if not exist "%WEB%\package.json" (
 echo [ERROR] No se encontro apps\web\package.json
 pause
 exit /b 1
)

where node >nul 2>&1
if errorlevel 1 (
 echo [ERROR] Node.js no esta disponible en PATH.
 pause
 exit /b 1
)

echo [1/3] Verificando Backend...
if not exist "%API%\dist\main.js" (
 echo       Compilando Backend...
 cd /d "%ROOT%"
 call npm.cmd run build --workspace apps/api
 if errorlevel 1 (
  echo [ERROR] Fallo la compilacion del Backend.
  pause
  exit /b 1
 )
)

echo [2/3] Iniciando Backend GPR en puerto 3000...
start "GPR - Backend API" cmd /k "cd /d ""%API%"" && node --enable-source-maps .\dist\main"

timeout /t 3 /nobreak >nul

echo [3/3] Iniciando Frontend GPR...
start "GPR - Frontend Web" cmd /k "cd /d ""%WEB%"" && npm.cmd run dev"

timeout /t 3 /nobreak >nul
start "" "http://localhost:5173"

echo.
echo GPR iniciado correctamente.
echo Backend : http://localhost:3000
echo Frontend: http://localhost:5173
echo.
echo Esta ventana se cerrara automaticamente.
timeout /t 4 /nobreak >nul
endlocal
exit
