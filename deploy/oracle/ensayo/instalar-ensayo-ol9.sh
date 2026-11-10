#!/usr/bin/env bash
# GPR · ORACLE-01 · Instalación del ENSAYO en Oracle Linux 9 aarch64 (instancia Always Free).
# Solo repositorios oficiales: Oracle Linux (BaseOS/AppStream/CodeReady), EPEL de Oracle y PGDG (PostgreSQL).
# - NO abre puertos públicos (firewalld queda solo con ssh). NO configura DNS, TLS público, correo ni secretos reales.
# - PostgreSQL 18 escucha solo en localhost, zona America/Santiago, con btree_gist (contrib).
# Uso (como usuario opc, con sudo):  bash instalar-ensayo-ol9.sh
set -euo pipefail
log() { echo; echo "== $*"; }
[ "$(uname -m)" = "aarch64" ] || { echo "Este script es para aarch64 (Ampere A1)"; exit 1; }
. /etc/os-release; [[ "$VERSION_ID" == 9* ]] || { echo "Se esperaba Oracle Linux 9 (encontrado: $PRETTY_NAME)"; exit 1; }

log "Zona horaria y locale"
sudo timedatectl set-timezone America/Santiago
sudo dnf -y -q install glibc-langpack-es

log "Repositorios: EPEL de Oracle y CodeReady Builder"
sudo dnf -y -q install oracle-epel-release-el9
sudo dnf config-manager --set-enabled ol9_codeready_builder || true

log "Node.js 22 (AppStream)"
if ! node -v 2>/dev/null | grep -q '^v22'; then
  sudo dnf -y -q module reset nodejs || true
  sudo dnf -y -q module enable nodejs:22
  sudo dnf -y -q install nodejs npm
fi
node -v

log "PostgreSQL 18 (PGDG EL-9 aarch64)"
if ! rpm -q pgdg-redhat-repo >/dev/null 2>&1; then
  sudo dnf -y -q install "https://download.postgresql.org/pub/repos/yum/reporpms/EL-9-aarch64/pgdg-redhat-repo-latest.noarch.rpm"
fi
sudo dnf -y -q module disable postgresql || true
sudo dnf -y -q install postgresql18-server postgresql18-contrib
if [ ! -f /var/lib/pgsql/18/data/PG_VERSION ]; then sudo /usr/pgsql-18/bin/postgresql-18-setup initdb; fi
CONF=/var/lib/pgsql/18/data/postgresql.conf
sudo sed -i "s/^#\?listen_addresses.*/listen_addresses = 'localhost'/" "$CONF"
sudo sed -i "s/^#\?timezone = .*/timezone = 'America\/Santiago'/" "$CONF"
sudo sed -i "s/^#\?log_timezone = .*/log_timezone = 'America\/Santiago'/" "$CONF"
# Autenticación: solo local; contraseñas scram para TCP local (la app), peer para el usuario postgres.
HBA=/var/lib/pgsql/18/data/pg_hba.conf
sudo cp -n "$HBA" "$HBA.orig"
sudo tee "$HBA" >/dev/null <<'H'
local   all   postgres                 peer
local   all   all                      scram-sha-256
host    all   all   127.0.0.1/32       scram-sha-256
host    all   all   ::1/128            scram-sha-256
H
sudo systemctl enable --now postgresql-18
sudo systemctl restart postgresql-18
sudo ln -sf /usr/pgsql-18/bin/psql /usr/local/bin/psql
sudo ln -sf /usr/pgsql-18/bin/pg_dump /usr/local/bin/pg_dump
sudo ln -sf /usr/pgsql-18/bin/pg_restore /usr/local/bin/pg_restore

log "Chromium (EPEL, sin snap), fuentes y utilidades"
sudo dnf -y -q install chromium google-carlito-fonts fontconfig nginx git tar openssl
fc-cache -f >/dev/null
command -v chromium-browser || command -v chromium

log "Firewall: solo ssh (el ensayo no publica 80/443)"
sudo systemctl enable --now firewalld
sudo firewall-cmd --permanent --remove-service=http  >/dev/null 2>&1 || true
sudo firewall-cmd --permanent --remove-service=https >/dev/null 2>&1 || true
sudo firewall-cmd --reload >/dev/null
sudo firewall-cmd --list-services

log "SELinux: nginx podrá hablar con la API local cuando se use (ensayo de origen único)"
sudo setsebool -P httpd_can_network_connect 1 || true
getenforce

log "Listo. Siguiente: bash deploy/oracle/validar-instancia.sh"
