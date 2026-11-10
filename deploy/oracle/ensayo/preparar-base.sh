#!/usr/bin/env bash
# GPR · ORACLE-01 · Prepara el ENSAYO con datos FICTICIOS en Linux (instancia Oracle o cualquier Linux con PostgreSQL 18).
# Crea la base temporal gpr_ensayo con un rol dueño SIN superusuario, aplica las 108 migraciones y el seed de catálogos
# públicos, y compila la API (dist_ensayo) y el build público del portal. NO usa ni copia datos reales.
# Uso (desde la raíz del repositorio):  bash deploy/oracle/ensayo/preparar-base.sh
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/../../.." && pwd)
ENSAYO_DIR=${ENSAYO_DIR:-/tmp/gpr-ensayo}; mkdir -p "$ENSAYO_DIR"; chmod 700 "$ENSAYO_DIR"
PW=$(openssl rand -hex 18)
sudo -u postgres psql -v ON_ERROR_STOP=1 -q <<SQL
DROP DATABASE IF EXISTS gpr_ensayo;
DROP ROLE IF EXISTS gpr_ensayo_owner;
CREATE ROLE gpr_ensayo_owner LOGIN NOSUPERUSER NOCREATEROLE NOBYPASSRLS PASSWORD '$PW';
CREATE DATABASE gpr_ensayo OWNER gpr_ensayo_owner ENCODING 'UTF8' LC_COLLATE 'es_CL.UTF-8' LC_CTYPE 'es_CL.UTF-8' TEMPLATE template0;
SQL
sudo -u postgres psql -d gpr_ensayo -qc 'ALTER SCHEMA public OWNER TO gpr_ensayo_owner'
URL="postgresql://gpr_ensayo_owner:$PW@127.0.0.1:5432/gpr_ensayo"
umask 077; echo "export DATABASE_URL='$URL' ENSAYO_DIR='$ENSAYO_DIR' ENSAYO_DIST=dist_ensayo" > "$ENSAYO_DIR/entorno.sh"
cd "$ROOT/apps/api"
npm ci --no-audit --no-fund >/dev/null
DATABASE_URL="$URL" npx prisma migrate deploy | tail -1
DATABASE_URL="$URL" npx tsx prisma/seed.ts | tail -1
n=$(sudo -u postgres psql -d gpr_ensayo -tAc 'select count(*) from _prisma_migrations where finished_at is not null')
echo "migraciones aplicadas: $n (esperadas: 108)"; [ "$n" = "108" ]
node_modules/.bin/tsc -p tsconfig.build.json --outDir dist_ensayo --incremental false
cd "$ROOT/apps/web" && npm ci --no-audit --no-fund >/dev/null && npm run build:portal | tail -1
openssl req -x509 -newkey rsa:2048 -nodes -keyout "$ENSAYO_DIR/tls.key" -out "$ENSAYO_DIR/tls.crt" -days 2 -subj "/CN=127.0.0.1" -addext "subjectAltName=IP:127.0.0.1,DNS:localhost" 2>/dev/null
echo "Listo. Ejecute:  source $ENSAYO_DIR/entorno.sh && cd $ROOT/apps/api && node $ROOT/deploy/oracle/ensayo/arq-e2e.mjs"
