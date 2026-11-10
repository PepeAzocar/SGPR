#!/usr/bin/env bash
# GPR · ARQ-PORTAL-02 · verificación EXTERNA de exposición (ejecutar desde una red fuera del servidor).
# Uso: ./verificar-exposicion.sh portal.dominio.cl [ip_publica]
# Solo hace solicitudes GET/POST sin credenciales. Sale con código 1 si algo administrativo o interno responde.
set -u
H="${1:?indique el dominio del portal}"; IP="${2:-}"
fail=0
check() { # método ruta códigos_aceptados descripción
  local code; code=$(curl -s -o /dev/null -w '%{http_code}' -X "$1" --path-as-is "https://$H$2")
  if [[ " $3 " == *" $code "* ]]; then echo "OK    $1 $2 → $code ($4)"; else echo "FALLA $1 $2 → $code (esperado $3: $4)"; fail=1; fi
}
echo "== Portal público"
check GET /colaborador "200" "build público"
check GET /api/health "200" "estado sin datos"
check GET /api/portal/auth/capabilities "200" "API del portal"
check GET /api/portal/payslips "401" "requiere sesión"
echo "== Administración y servicios internos (deben ser 404)"
for p in /api /api/auth/login /api/users /api/vacations/requests /api/payroll-books/remuneraciones /api/payroll-results /api/document-management/documents /api/portal-assist/sessions /api/privacy/requests /API/VACATIONS/requests /api/portal/../vacations/requests /api/portal/%2e%2e/users /api/public/otra /.env /backup.sql; do
  check GET "$p" "404" "no expuesto"
done
check POST /api/auth/login "404" "login administrativo no expuesto"
echo "== Encabezados"
hdr=$(curl -sI "https://$H/colaborador")
for h in strict-transport-security content-security-policy x-frame-options x-content-type-options referrer-policy; do
  grep -qi "^$h:" <<<"$hdr" && echo "OK    encabezado $h" || { echo "FALLA falta el encabezado $h"; fail=1; }
done
grep -qi '^x-powered-by' <<<"$hdr" && { echo "FALLA x-powered-by visible"; fail=1; } || echo "OK    sin x-powered-by"
if [ -n "$IP" ]; then
  echo "== Puertos directos en $IP (deben estar cerrados)"
  for port in 3000 3001 5432; do
    if timeout 5 bash -c "echo > /dev/tcp/$IP/$port" 2>/dev/null; then echo "FALLA puerto $port abierto"; fail=1; else echo "OK    puerto $port cerrado"; fi
  done
fi
exit $fail
