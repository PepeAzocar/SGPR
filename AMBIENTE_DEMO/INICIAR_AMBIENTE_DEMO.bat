@echo off
setlocal
title GPR - Ambiente DEMO (copia aislada)
rem Abre GPR sobre la COPIA AISLADA gpr_tmp_demo (empresa DEMOSTRACION GPR).
rem No toca la base oficial gpr ni la API oficial del puerto 3000.

set "HERE=%~dp0"
set "WEB=%HERE%..\apps\web"

echo ============================================================
echo   GPR - AMBIENTE DEMO (copia aislada, NO es la base oficial)
echo ============================================================
echo.
echo  Ingrese con su cuenta y codigo del autenticador habituales.
echo  Para cerrar el ambiente, cierre las dos ventanas "GPR DEMO".
echo.

start "GPR DEMO - API (puerto 3100)" cmd /k "node "%HERE%iniciar-api-demo.cjs""
start "GPR DEMO - Web (puerto 5190)" cmd /k "cd /d "%WEB%" && set VITE_API_URL=http://localhost:3100/api&& npm.cmd run dev -- --port 5190 --strictPort"

echo  Esperando que el ambiente inicie...
timeout /t 20 /nobreak >nul
start "" "http://localhost:5190"
endlocal
