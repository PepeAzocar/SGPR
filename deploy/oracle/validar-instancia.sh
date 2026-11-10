#!/usr/bin/env bash
# GPR · ORACLE-01 · Validación de la instancia Oracle (Ampere A1, aarch64) ANTES de instalar GPR.
# Ejecutar en la VM como usuario con sudo:  bash validar-instancia.sh
# Solo lectura y pruebas en /tmp: no instala, no modifica configuración ni toca datos.
# Sale con código 1 si algún requisito obligatorio falla. El resultado es la evidencia de "validado en Oracle".
set -u
fail=0; warn=0
ok()   { echo "OK     $*"; }
bad()  { echo "FALLA  $*"; fail=1; }
adv()  { echo "AVISO  $*"; warn=1; }
have() { command -v "$1" >/dev/null 2>&1; }

echo "== Plataforma"
arch=$(uname -m); [ "$arch" = "aarch64" ] && ok "arquitectura $arch" || bad "arquitectura $arch (se esperaba aarch64 / Ampere A1)"
. /etc/os-release 2>/dev/null; echo "       sistema: ${PRETTY_NAME:-desconocido}"
mem=$(awk '/MemTotal/{printf "%d", $2/1048576}' /proc/meminfo); [ "$mem" -ge 10 ] && ok "memoria ${mem} GB" || adv "memoria ${mem} GB (Always Free permite hasta 12 GB en A1)"
cpu=$(nproc); [ "$cpu" -ge 2 ] && ok "$cpu OCPU" || adv "$cpu OCPU (Always Free permite hasta 2 en A1)"
disk=$(df -BG --output=size / | tail -1 | tr -dc 0-9); [ "$disk" -ge 45 ] && ok "disco raíz ${disk} GB" || adv "disco raíz ${disk} GB"

echo "== Node.js y Prisma"
if have node; then v=$(node -p 'process.versions.node'); [ "${v%%.*}" -ge 22 ] && ok "Node $v ($(node -p process.arch))" || bad "Node $v (se requiere 22 LTS)"; else bad "Node no instalado"; fi
have npm && ok "npm $(npm -v)" || bad "npm no instalado"
ossl=$(openssl version 2>/dev/null | awk '{print $2}'); case "$ossl" in 3.*) ok "OpenSSL $ossl (Prisma: linux-arm64-openssl-3.0.x)";; *) bad "OpenSSL '$ossl' (Prisma 7 requiere 3.x para su motor de migraciones)";; esac

echo "== PostgreSQL"
if have psql; then pv=$(psql --version | grep -oE '[0-9]+' | head -1); [ "$pv" = "18" ] && ok "cliente PostgreSQL $pv" || bad "PostgreSQL $pv (GPR usa 18)"; else bad "PostgreSQL no instalado"; fi
if sudo -n -u postgres psql -tAc 'select 1' >/dev/null 2>&1; then
  la=$(sudo -u postgres psql -tAc 'show listen_addresses'); [ "$la" = "localhost" ] && ok "listen_addresses = localhost" || bad "listen_addresses = '$la' (debe ser localhost)"
  tz=$(sudo -u postgres psql -tAc 'show timezone'); [ "$tz" = "America/Santiago" ] && ok "zona horaria de PostgreSQL $tz" || bad "zona horaria de PostgreSQL '$tz' (GPR opera con America/Santiago)"
  sudo -u postgres psql -tAc "select 1 from pg_available_extensions where name='btree_gist'" | grep -q 1 && ok "extensión btree_gist disponible" || bad "falta btree_gist (postgresql18-contrib)"
  hba=$(sudo -u postgres psql -tAc "select count(*) from pg_hba_file_rules where type like 'host%' and address not in ('127.0.0.1','::1')"); [ "$hba" = "0" ] && ok "pg_hba solo acepta conexiones locales" || bad "pg_hba admite $hba reglas remotas"
else adv "no se pudo consultar PostgreSQL como usuario postgres (¿servicio detenido?)"; fi
locale -a 2>/dev/null | grep -qi '^es_CL\.utf-\?8$' && ok "locale es_CL.UTF-8 disponible (para crear la base)" || bad "falta el locale es_CL.UTF-8 (glibc-langpack-es)"

echo "== Zona horaria del sistema"
stz=$(timedatectl show -p Timezone --value 2>/dev/null); [ "$stz" = "America/Santiago" ] && ok "sistema en $stz" || bad "sistema en '$stz' (configure America/Santiago)"

echo "== Chromium y PDF oficial (sin snap: necesita leer /tmp del servicio)"
CH="${PDF_CHROME_PATH:-}"; for c in /usr/bin/chromium-browser /usr/bin/chromium /usr/lib64/chromium-browser/headless_shell; do [ -z "$CH" ] && [ -x "$c" ] && CH="$c"; done
if [ -z "$CH" ]; then bad "Chromium no encontrado (Oracle Linux 9: EPEL 'chromium' o 'chromium-headless'; configure PDF_CHROME_PATH)";
else
  readlink -f "$CH" | grep -q '/snap/' && bad "Chromium es snap ($CH): no puede leer los archivos temporales del servicio" || ok "Chromium: $CH ($("$CH" --version 2>/dev/null | head -1))"
  have fc-match && { fm=$(fc-match Calibri); echo "$fm" | grep -qi carlito && ok "Calibri → $fm (métricas idénticas)" || bad "Calibri → $fm (instale Carlito: google-carlito-fonts)"; } || bad "fontconfig no disponible"
  T=$(mktemp -d); printf '<!doctype html><meta charset="utf-8"><body style="font-family:Calibri,Carlito,Arial"><h1>GPR · prueba de PDF</h1><p>Liquidación ficticia — áéíóú ñ $ 1.234.567</p></body>' > "$T/p.html"
  if timeout 60 "$CH" --headless=new --disable-gpu --no-first-run --no-default-browser-check --disable-extensions --user-data-dir="$T/perfil" --no-pdf-header-footer --print-to-pdf="$T/p.pdf" "file://$T/p.html" >/dev/null 2>&1 && head -c4 "$T/p.pdf" | grep -q '%PDF'; then
    ok "Chromium genera PDF con los mismos parámetros que GPR ($(stat -c %s "$T/p.pdf") bytes; con sandbox)"
  else bad "Chromium no generó el PDF con los parámetros de GPR (revisar sandbox / dependencias)"; fi
  rm -rf "$T"
fi

echo "== Red y exposición"
if have firewall-cmd; then fz=$(sudo firewall-cmd --list-services 2>/dev/null; sudo firewall-cmd --list-ports 2>/dev/null); echo "$fz" | grep -qE '(^| )(3000|3001|5432)/tcp' && bad "firewalld abre puertos internos: $fz" || ok "firewalld: $(echo $fz | tr '\n' ' ')"; else adv "firewalld no disponible (verifique el firewall del sistema)"; fi
for p in 3000 3001 5432; do a=$(ss -ltnH "sport = :$p" 2>/dev/null | awk '{print $4}' | head -1); [ -z "$a" ] && echo "       puerto $p sin escuchar (aún)" || { echo "$a" | grep -qE '^(127\.0\.0\.1|\[::1\]):' && ok "puerto $p solo local ($a)" || bad "puerto $p expuesto ($a)"; }; done
if have getenforce; then se=$(getenforce); echo "       SELinux: $se"; [ "$se" = "Enforcing" ] && { getsebool httpd_can_network_connect 2>/dev/null | grep -q 'on$' && ok "SELinux permite a nginx conectar con la API local" || adv "active: setsebool -P httpd_can_network_connect 1 (nginx → 127.0.0.1:3001)"; }; fi
timeout 6 bash -c 'echo > /dev/tcp/smtp-relay.brevo.com/587' 2>/dev/null && ok "salida SMTP 587 disponible" || adv "salida SMTP 587 no disponible (Oracle bloquea el 25; use 587 o solicite habilitación)"

echo "== Resultado"
[ $fail -eq 0 ] && echo "INSTANCIA APTA para el ensayo de GPR${warn:+ (con avisos)}" || echo "INSTANCIA NO APTA: corrija las FALLAS"
exit $fail
